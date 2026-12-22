"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/rbac";
import { roleAtLeast } from "@/lib/constants";
import { getToOrderBySupplier, getSettings } from "@/lib/metrics";
import { nextPoNumber, orderCurrencyFor, toOrderCurrency, toHomeCurrency } from "@/lib/po-create";
import { conversionIsReliable, type CostLine } from "@/lib/po-item-cost";
import { previewItemCostSync, syncItemCostsFromLatestPo, withItemCostUpdates } from "@/lib/po-item-cost-sync";
import { cleanChargeDescription, isStockLine, nonStockCreateData, stockItemIds } from "@/lib/po-line";
import { bookReceipts } from "@/lib/po-receive";
import { linkOrderedPoById } from "@/lib/item-supplier";
import { findItemByMpn } from "@/lib/mpn";
import type { ActionResult } from "@/lib/actions";
import {
  EDITABLE,
  SENT,
  CANCELLABLE,
  DELETABLE,
  statusRefusal,
  overReceipts,
  overMessage,
  CLOSED_PO_LIST_HREF,
} from "@/lib/po-status";

/** Same shape as every other action result, so the delete button can show the reason. */
export type PoDeleteResult = ActionResult;

/**
 * Every action below names the statuses it is valid in, and checks. Each one is a POST
 * endpoint that anyone signed in can reach whatever buttons the page happens to render, so
 * hiding a button is not the same as refusing the request. The rules themselves are in
 * `po-status.ts`, where they can be checked without a database.
 */

/**
 * Refuse an action and say why, on the order itself.
 *
 * These are plain form actions returning void, so there is no return value the page can
 * read. The reason travels in the query string and the PO page renders it — a refusal the
 * user cannot see is indistinguishable from the button not working, which is how a guard
 * ends up being reported as a bug of its own.
 */
function refuse(poId: string, reason: string): never {
  redirect(`/purchase-orders/${poId}?problem=${encodeURIComponent(reason)}`);
}

/** The same channel for something that went through but is worth saying out loud. */
function notify(poId: string, message: string): never {
  redirect(`/purchase-orders/${poId}?note=${encodeURIComponent(message)}`);
}

/** Load a PO and refuse the action unless it is in one of `allowed`. */
async function poForAction(poId: string, allowed: string[], what: string) {
  const po = await prisma.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } });
  if (!po) redirect("/purchase-orders");
  const reason = statusRefusal(po.poNumber, po.status, allowed, what);
  if (reason) refuse(po.id, reason);
  return po;
}

function revalidatePo(id?: string) {
  if (id) revalidatePath(`/purchase-orders/${id}`);
  revalidatePath("/purchase-orders");
  // Receiving or cancelling moves an order onto the closed page. Revalidating
  // the parent page does not refresh a page beneath it.
  revalidatePath(CLOSED_PO_LIST_HREF);
  revalidatePath("/parts");
  revalidatePath("/products");
  revalidatePath("/to-order");
  revalidatePath("/");
}

interface PoForPrices {
  id: string;
  poNumber: string;
  status: string;
  orderedAt: Date | null;
  createdAt: Date;
  currency: string;
  fxToHome: number;
  supplierId: string | null;
  lines: { id: string; itemId: string | null; lineType: string; unitCost: number }[];
}

/**
 * Apply cost_<lineId> inputs to PO lines, then set each part's cost from its
 * latest purchase order — which may be this line, or an older edit that leaves
 * a newer order in place.
 *
 * The price typed on a line is in the order's currency. The part's cost is in
 * the home currency. The conversion, and the choice of which order is latest,
 * live in `po-item-cost.ts`. A line whose typed price did not change is left
 * alone, so saving the form does not reprice parts that have not been edited.
 *
 * `onlyLineId` limits the read to one row. Receiving a single line submits the
 * whole form, and the other rows' prices are not being edited.
 */
async function applyLinePrices(
  po: PoForPrices,
  formData: FormData,
  userId: string | null | undefined,
  onlyLineId?: string,
): Promise<{ error: string | null; note: string | null }> {
  const source = onlyLineId ? po.lines.filter((line) => line.id === onlyLineId) : po.lines;
  const pending: { id: string; itemId: string | null; lineType: string; nextCost: number }[] = [];
  for (const line of source) {
    const raw = formData.get(`cost_${line.id}`);
    if (raw == null || String(raw).trim() === "") continue;
    const cost = Number(raw);
    if (!Number.isFinite(cost) || cost < 0 || cost === line.unitCost) continue;
    pending.push({ id: line.id, itemId: line.itemId, lineType: line.lineType, nextCost: cost });
  }
  if (pending.length === 0) return { error: null, note: null };

  // A charge has no part to reprice. Its unit cost is still saved below.
  // Check every part before writing any line, so a missing supplier doesn't
  // leave half the order repriced and the rest untouched.
  const stockPending = pending.filter((line) => isStockLine(line));
  const preview = stockPending.length
    ? await previewItemCostSync(
        stockPending.map((line) => line.itemId),
        (lines) =>
          lines.map((line) => {
            const next = stockPending.find((change) => change.id === line.lineId);
            return next ? { ...line, unitCost: next.nextCost } : line;
          }),
      )
    : { ok: true as const, updates: [], note: null };
  if (!preview.ok) return { error: preview.error, note: null };

  await withItemCostUpdates(preview.updates, userId, async (tx) => {
    for (const line of pending) {
      await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { unitCost: line.nextCost } });
    }
  });
  return { error: null, note: preview.note };
}

/** Create a draft PO from the current To-Order suggestions for one supplier group. */
export async function createPoFromReorder(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const supplierKey = String(formData.get("supplierKey") ?? ""); // supplierId or "__none__"
  const [settings, groups] = await Promise.all([getSettings(), getToOrderBySupplier()]);
  const group = groups.find((g) => (g.supplierId ?? "__none__") === supplierKey);
  if (!group || group.parts.length === 0) redirect("/to-order");

  const { currency, fxToHome } = await orderCurrencyFor(group.supplierId, settings.currency);
  const po = await prisma.purchaseOrder.create({
    data: {
      poNumber: await nextPoNumber(),
      supplierId: group.supplierId,
      status: "DRAFT",
      currency,
      fxToHome,
      userId: user.id,
      lines: {
        create: group.parts.map((p) => ({
          itemId: p.id,
          qtyOrdered: p.reorder.suggestedOrderQty,
          // The part's cost is in the home currency; the line is in the order's.
          unitCost: toOrderCurrency(p.unitCost ?? 0, fxToHome),
        })),
      },
    },
  });
  // A new draft is an order placed. The part cost follows the latest line, which
  // is usually this one; a price seeded from the part's own cost does not change it.
  const sync = await syncItemCostsFromLatestPo(
    group.parts.map((p) => p.id),
    user.id,
  );
  revalidatePo();
  if (!sync.ok) refuse(po.id, sync.error);
  if (sync.note) notify(po.id, sync.note);
  redirect(`/purchase-orders/${po.id}`);
}

/** Create an empty draft PO for a supplier. */
export async function createBlankPo(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const supplierId = String(formData.get("supplierId") ?? "").trim() || null;
  const settings = await getSettings();
  const { currency, fxToHome } = await orderCurrencyFor(supplierId, settings.currency);
  const po = await prisma.purchaseOrder.create({
    data: {
      poNumber: await nextPoNumber(),
      supplierId,
      status: "DRAFT",
      currency,
      fxToHome,
      userId: user.id,
    },
  });
  revalidatePo();
  redirect(`/purchase-orders/${po.id}`);
}

/**
 * Line price in `currency` after a supplier change.
 *
 * Same currency keeps the figure. A different currency takes the price back to
 * the home currency at the rate already on the order, then out again at the new
 * rate — otherwise AUD figures silently become USD ones.
 */
function lineCostInCurrency(
  unitCost: number,
  oldFx: number,
  newFx: number,
  currencyChanged: boolean,
): number {
  if (!currencyChanged) return unitCost;
  return toOrderCurrency(toHomeCurrency(unitCost, oldFx), newFx);
}

/** Assign the supplier. Draft only — the supplier is part of what gets sent. */
export async function setPoSupplier(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const id = String(formData.get("poId") ?? "");
  const po = await poForAction(id, EDITABLE, "Changing the supplier");
  const supplierId = String(formData.get("supplierId") ?? "").trim() || null;
  const settings = await getSettings();
  const { currency, fxToHome } = await orderCurrencyFor(supplierId, settings.currency);
  const currencyChanged = currency !== po.currency;
  // Re-saving the same currency fetches a fresh rate and stores it. That must
  // not revalue the part: the price paid was fixed when the line was written.
  // The exception is a foreign order whose stored rate was the missing-rate
  // fallback (exactly 1) and now has a real rate — conversion was impossible
  // before and is possible now.
  const wasReliable = conversionIsReliable(po.currency, po.fxToHome, settings.currency);
  const nowReliable = conversionIsReliable(currency, fxToHome, settings.currency);
  const shouldSync = currencyChanged || (!wasReliable && nowReliable);

  const nextCosts = new Map(
    po.lines.map((line) => [line.id, lineCostInCurrency(line.unitCost, po.fxToHome, fxToHome, currencyChanged)]),
  );
  const itemIds = stockItemIds(po.lines);
  const preview = shouldSync && itemIds.length > 0
    ? await previewItemCostSync(
        itemIds,
        (lines) =>
          lines.map((line) => {
            if (line.poId !== po.id) return line;
            return {
              ...line,
              unitCost: nextCosts.get(line.lineId) ?? line.unitCost,
              currency,
              fxToHome,
              supplierId,
            };
          }),
      )
    : { ok: true as const, updates: [], note: null };
  if (!preview.ok) refuse(po.id, preview.error);

  await withItemCostUpdates(preview.updates, user.id, async (tx) => {
    if (currencyChanged) {
      for (const line of po.lines) {
        const next = nextCosts.get(line.id);
        if (next != null && next !== line.unitCost) {
          await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { unitCost: next } });
        }
      }
    }
    await tx.purchaseOrder.update({ where: { id }, data: { supplierId, currency, fxToHome } });
  });
  revalidatePo(id);
  const bits = [
    currencyChanged ? `${po.poNumber} is now a ${currency} order — line prices were converted from ${po.currency}.` : null,
    preview.note,
  ].filter((bit): bit is string => !!bit);
  if (bits.length > 0) notify(id, bits.join(" "));
}

/**
 * The date the order is needed by, and the note the supplier reads.
 *
 * Both already existed on the row and neither had anywhere to be entered, so the "Required
 * by" and "Notes" rows of the printed order were always blank.
 */
export async function setPoDetails(formData: FormData): Promise<void> {
  await requireRole("MANAGER");
  const id = String(formData.get("poId") ?? "");
  await poForAction(id, EDITABLE, "Changing the order details");

  const raw = String(formData.get("expectedAt") ?? "").trim();
  const expectedAt = raw === "" ? null : new Date(`${raw}T00:00:00Z`);
  if (expectedAt && Number.isNaN(expectedAt.getTime())) refuse(id, "That required-by date could not be read.");

  await prisma.purchaseOrder.update({
    where: { id },
    data: { expectedAt, notes: String(formData.get("notes") ?? "").trim() || null },
  });
  revalidatePo(id);
}

/** Save qty_<lineId> + cost_<lineId> inputs on a draft PO's lines in one go. */
export async function updatePoLines(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, EDITABLE, "Editing lines");

  const descriptions: { id: string; description: string }[] = [];
  for (const line of po.lines) {
    if (isStockLine(line)) continue;
    const raw = formData.get(`desc_${line.id}`);
    if (raw == null) continue;
    const cleaned = cleanChargeDescription(String(raw));
    if (!cleaned.ok) refuse(poId, cleaned.error);
    if (cleaned.description !== (line.description ?? "")) descriptions.push({ id: line.id, description: cleaned.description });
  }

  for (const line of po.lines) {
    const raw = formData.get(`qty_${line.id}`);
    if (raw == null || String(raw).trim() === "") continue;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0 || qty === line.qtyOrdered) continue;
    await prisma.purchaseOrderLine.update({ where: { id: line.id }, data: { qtyOrdered: qty } });
  }
  for (const update of descriptions) {
    await prisma.purchaseOrderLine.update({ where: { id: update.id }, data: { description: update.description } });
  }
  const price = await applyLinePrices(po, formData, user.id);
  if (price.error) refuse(poId, price.error);
  revalidatePo(poId);
  if (price.note) notify(poId, price.note);
}

/** Save prices on a sent (ordered/partial) PO without receiving anything. */
export async function savePoLinePrices(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, SENT, "Saving prices on a sent order");
  const price = await applyLinePrices(po, formData, user.id);
  if (price.error) refuse(poId, price.error);
  revalidatePo(poId);
  if (price.note) notify(poId, price.note);
}

/**
 * Drop a line from a draft.
 *
 * Draft only, and the line has to belong to this order: deleting a received line would
 * erase the record of a delivery while the stock it booked in stays on the shelf, leaving
 * a movement in the ledger with nothing to explain it.
 *
 * `lineId` arrives bound rather than through the form. A row's remove button cannot carry
 * it as a hidden input — every row is in the same form, so they would all submit and the
 * first would win — and the submitter button's own name and value is not a documented way
 * to get a value into a server function. Binding is, and it survives without JavaScript.
 */
export async function removePoLine(lineId: string, formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, EDITABLE, "Removing a line");

  const line = po.lines.find((l) => l.id === lineId);
  if (!line) refuse(po.id, "That line is not on this order.");
  if (line.qtyReceived > 0)
    refuse(po.id, `${line.qtyReceived} of that line has already been received, so it can't be removed.`);

  // A charge is not a part. Removing it does not reprice anything.
  if (!isStockLine(line)) {
    await prisma.purchaseOrderLine.delete({ where: { id: lineId } });
    revalidatePo(poId);
    return;
  }

  // The part cost follows whatever order is still the latest after this line is gone.
  // If nothing remains, the cost stays — it is not cleared.
  const preview = await previewItemCostSync([line.itemId], (lines) => lines.filter((l) => l.lineId !== lineId));
  if (!preview.ok) refuse(po.id, preview.error);
  await withItemCostUpdates(preview.updates, user.id, async (tx) => {
    await tx.purchaseOrderLine.delete({ where: { id: lineId } });
  });
  revalidatePo(poId);
  if (preview.note) notify(po.id, preview.note);
}

export async function addPoLine(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, EDITABLE, "Adding a line");
  const partNumber = String(formData.get("partNumber") ?? "").trim();
  const qty = Math.max(1, Number(String(formData.get("qty") ?? "1")));
  const costRaw = String(formData.get("unitCost") ?? "").trim();
  const cost = costRaw === "" ? null : Math.max(0, Number(costRaw) || 0);
  // Item number first. A manufacturer part number, including a stored substitute,
  // resolves to the same part when the item number itself matches nothing.
  const item =
    (await prisma.item.findUnique({ where: { partNumber } })) ?? (await findItemByMpn(partNumber));
  // Previously an item number that matched nothing did nothing at all: the form cleared
  // and the line never appeared, which reads exactly like a broken button.
  if (!item)
    refuse(poId, `No part has the item number or manufacturer part number "${partNumber}". Check it on the Parts page.`);
  const existing = await prisma.purchaseOrderLine.findFirst({
    where: { purchaseOrderId: poId, itemId: item.id },
  });
  // A blank price on a line that is already there only adds quantity. The price
  // paid did not change, so the part cost is not recomputed.
  if (existing && (cost == null || cost === existing.unitCost)) {
    await prisma.purchaseOrderLine.update({
      where: { id: existing.id },
      data: { qtyOrdered: { increment: qty } },
    });
    revalidatePo(poId);
    return;
  }

  // Typed prices are already in the order's currency. A blank price on a new line
  // is seeded from the part's home-currency cost.
  const nextCost = cost ?? toOrderCurrency(item.unitCost ?? 0, po.fxToHome);
  const pending: CostLine = {
    itemId: item.id,
    lineId: existing?.id ?? "pending",
    unitCost: nextCost,
    poId: po.id,
    poNumber: po.poNumber,
    status: po.status,
    orderedAt: po.orderedAt,
    createdAt: po.createdAt,
    currency: po.currency,
    fxToHome: po.fxToHome,
    supplierId: po.supplierId,
  };
  const preview = await previewItemCostSync([item.id], (lines) => {
    if (existing) return lines.map((line) => (line.lineId === existing.id ? { ...line, unitCost: nextCost } : line));
    return [...lines, pending];
  });
  if (!preview.ok) refuse(poId, preview.error);
  await withItemCostUpdates(preview.updates, user.id, async (tx) => {
    if (existing) {
      await tx.purchaseOrderLine.update({
        where: { id: existing.id },
        data: { qtyOrdered: { increment: qty }, unitCost: nextCost },
      });
    } else {
      await tx.purchaseOrderLine.create({
        data: {
          purchaseOrderId: poId,
          itemId: item.id,
          lineType: "STOCK",
          qtyOrdered: qty,
          unitCost: nextCost,
        },
      });
    }
  });
  revalidatePo(poId);
  if (preview.note) notify(poId, preview.note);
}

/**
 * Add a tooling, NRE, freight, or other charge. No inventory part is involved,
 * so the part cost and the stock ledger are left alone.
 */
export async function addNonStockPoLine(formData: FormData): Promise<void> {
  await requireRole("MANAGER");
  const poId = String(formData.get("poId") ?? "");
  await poForAction(poId, EDITABLE, "Adding a charge");
  const costRaw = String(formData.get("unitCost") ?? "").trim();
  if (costRaw === "") refuse(poId, "Enter a unit cost for the charge.");
  const parsed = nonStockCreateData({
    description: String(formData.get("description") ?? ""),
    qty: Number(String(formData.get("qty") ?? "1")),
    unitCost: Number(costRaw),
  });
  if (!parsed.ok) refuse(poId, parsed.error);
  await prisma.purchaseOrderLine.create({
    data: { purchaseOrderId: poId, ...parsed.data },
  });
  revalidatePo(poId);
}

/**
 * Delete an order outright.
 *
 * A draft nobody was ever sent, or a cancelled order nobody is still acting on. A live
 * order is cancelled rather than erased, which keeps it and its history visible, because
 * somebody holds it and may yet deliver against it.
 *
 * Its lines go with it: the relation cascades. The one thing that outlives an order is the
 * inventory movement a receipt creates, which is why an order that ever took a delivery
 * stays — it is the only record of where that stock came from.
 */
export async function deletePo(poId: string): Promise<PoDeleteResult> {
  try {
    const user = await requireRole("MANAGER");
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: poId },
      select: { poNumber: true, status: true, lines: { select: { itemId: true, qtyReceived: true } } },
    });
    if (!po) return { ok: false, error: "Purchase order not found." };
    const refusal = statusRefusal(po.poNumber, po.status, DELETABLE, "Deleting");
    if (refusal)
      return {
        ok: false,
        error: CANCELLABLE.includes(po.status) ? `${refusal} Cancel it instead.` : refusal,
      };

    // The real test for a cancelled order: it may have taken a delivery before it was
    // abandoned. Those receipts are stock movements that name this order, and deleting it
    // would leave them pointing at nothing — stock on the shelf with no account of where
    // it came from.
    const received = po.lines.filter((l) => l.qtyReceived > 0);
    if (received.length > 0)
      return {
        ok: false,
        error: `${po.poNumber} took delivery of ${received.length} line(s) before it was closed, so it is the record of where that stock came from and can't be deleted.`,
      };

    const preview = await previewItemCostSync(
      stockItemIds(po.lines),
      (lines) => lines.filter((line) => line.poId !== poId),
    );
    if (!preview.ok) return { ok: false, error: preview.error };

    await withItemCostUpdates(preview.updates, user.id, async (tx) => {
      await tx.purchaseOrder.delete({ where: { id: poId } });
    });
    revalidatePo();
    const message = preview.note ? `${po.poNumber} deleted. ${preview.note}` : `${po.poNumber} deleted.`;
    return { ok: true, message };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not delete the purchase order." };
  }
}

/** Send the order. Draft only, and not an empty one. */
export async function markPoOrdered(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const id = String(formData.get("poId") ?? "");
  const po = await poForAction(id, EDITABLE, "Marking as ordered");
  if (po.lines.length === 0) refuse(po.id, `${po.poNumber} has no lines to order.`);

  // Sending moves the order date from the day the draft was raised to today, which
  // can make this order the latest one for its parts.
  const orderedAt = new Date();
  const preview = await previewItemCostSync(
    stockItemIds(po.lines),
    (lines) => lines.map((line) => (line.poId === po.id ? { ...line, orderedAt } : line)),
  );
  if (!preview.ok) refuse(po.id, preview.error);
  await withItemCostUpdates(preview.updates, user.id, async (tx) => {
    await tx.purchaseOrder.update({ where: { id }, data: { status: "ORDERED", orderedAt } });
    // Link after the status write so a draft that was never sent stays unlinked.
    await linkOrderedPoById(id, tx);
  });
  revalidatePo(id);
  if (preview.note) notify(po.id, preview.note);
}

/**
 * Put a sent order back to draft so its lines can be edited again.
 *
 * The missing transition: marking as ordered locked the lines permanently, so a PO sent by
 * mistake — or one the supplier came back on with different quantities — could only be
 * cancelled and rebuilt from nothing. Only while nothing has been received, because a
 * receipt is a real movement of stock and reopening the order it was booked against would
 * leave that movement explaining itself.
 */
export async function returnPoToDraft(formData: FormData): Promise<void> {
  const user = await requireRole("MANAGER");
  const id = String(formData.get("poId") ?? "");
  const po = await poForAction(id, SENT, "Reopening");

  const received = po.lines.filter((l) => l.qtyReceived > 0);
  if (received.length > 0)
    refuse(
      po.id,
      `${received.length} line(s) on ${po.poNumber} have already been received, so it can't go back to draft. Receive the rest, or cancel it.`,
    );

  // Clearing the sent date puts the order date back to the day the draft was raised.
  const preview = await previewItemCostSync(
    stockItemIds(po.lines),
    (lines) => lines.map((line) => (line.poId === po.id ? { ...line, orderedAt: null } : line)),
  );
  if (!preview.ok) refuse(po.id, preview.error);
  await withItemCostUpdates(preview.updates, user.id, async (tx) => {
    await tx.purchaseOrder.update({ where: { id }, data: { status: "DRAFT", orderedAt: null } });
  });
  revalidatePo(id);
  if (preview.note) notify(po.id, preview.note);
}

/**
 * Cancel the order. Anything short of fully received, because a received order is a record
 * of goods that are on the shelf — cancelling it would not take them back off.
 *
 * A partly-received order can be cancelled: that is giving up on the outstanding balance.
 * What arrived stays received, and its ledger entries stand.
 */
export async function cancelPo(formData: FormData): Promise<void> {
  await requireRole("MANAGER");
  const id = String(formData.get("poId") ?? "");
  const po = await poForAction(id, CANCELLABLE, "Cancelling");

  await prisma.purchaseOrder.update({ where: { id }, data: { status: "CANCELLED" } });
  revalidatePo(id);
  if (po.status === "PARTIAL") notify(po.id, `${po.poNumber} cancelled — what had already arrived stays received.`);
}

/** Parse a recv_<lineId> input. Blank means "nothing arrived for this line" — not zero-fill. */
function receivedQty(formData: FormData, lineId: string): number | null {
  const raw = String(formData.get(`recv_${lineId}`) ?? "").trim();
  if (raw === "") return null;
  const qty = Number(raw);
  return Number.isFinite(qty) && qty > 0 ? qty : null;
}


/**
 * Receive whatever quantities were typed in. Lines left blank are untouched, so a delivery
 * covering part of the order leaves the PO PARTIAL.
 */
export async function receivePo(formData: FormData): Promise<void> {
  const user = await requireRole("OPERATOR");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, SENT, "Receiving");

  // Managers may have edited prices in the same submit — apply those too, before any stock moves.
  let priceNote: string | null = null;
  if (roleAtLeast(user.role, "MANAGER")) {
    const price = await applyLinePrices(po, formData, user.id);
    if (price.error) refuse(po.id, price.error);
    priceNote = price.note;
  }

  const receipts = po.lines.flatMap((line) => {
    const qty = receivedQty(formData, line.id);
    return qty == null ? [] : [{ lineId: line.id, itemId: line.itemId, lineType: line.lineType, qty }];
  });
  if (receipts.length === 0) refuse(po.id, "Nothing was entered to receive. Type a quantity against the lines that arrived.");

  await bookReceipts(po, receipts, user.id);
  revalidatePo(poId);

  // Over-shipments happen and the goods are real, so they are booked in rather than
  // capped — but silently banking more than was ordered is how a count goes wrong later.
  const over = overReceipts(po.lines, receipts);
  const note = [priceNote, over.length > 0 ? overMessage(po.poNumber, over) : null].filter((bit): bit is string => !!bit);
  if (note.length > 0) notify(po.id, note.join(" "));
}

/** Receive a single line on its own — the common "one part turned up" case. */
export async function receivePoLine(lineId: string, formData: FormData): Promise<void> {
  const user = await requireRole("OPERATOR");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, SENT, "Receiving");

  const line = po.lines.find((l) => l.id === lineId);
  if (!line) refuse(po.id, "That line is not on this order.");
  let priceNote: string | null = null;
  if (roleAtLeast(user.role, "MANAGER")) {
    const price = await applyLinePrices(po, formData, user.id, lineId);
    if (price.error) refuse(po.id, price.error);
    priceNote = price.note;
  }

  // Blank box on the line being received = receive the rest of it.
  const qty = receivedQty(formData, lineId) ?? Math.max(0, line.qtyOrdered - line.qtyReceived);
  if (qty <= 0) refuse(po.id, "That line is already fully received.");

  await bookReceipts(po, [{ lineId, itemId: line.itemId, lineType: line.lineType, qty }], user.id);
  revalidatePo(poId);

  const over = overReceipts(po.lines, [{ lineId, qty }]);
  const note = [priceNote, over.length > 0 ? overMessage(po.poNumber, over) : null].filter((bit): bit is string => !!bit);
  if (note.length > 0) notify(po.id, note.join(" "));
}

/** Receive every outstanding quantity at once — the whole order turned up together. */
export async function receivePoRemaining(formData: FormData): Promise<void> {
  const user = await requireRole("OPERATOR");
  const poId = String(formData.get("poId") ?? "");
  const po = await poForAction(poId, SENT, "Receiving");

  let priceNote: string | null = null;
  if (roleAtLeast(user.role, "MANAGER")) {
    const price = await applyLinePrices(po, formData, user.id);
    if (price.error) refuse(po.id, price.error);
    priceNote = price.note;
  }

  const receipts = po.lines.flatMap((line) => {
    const qty = Math.max(0, line.qtyOrdered - line.qtyReceived);
    return qty > 0 ? [{ lineId: line.id, itemId: line.itemId, lineType: line.lineType, qty }] : [];
  });
  if (receipts.length === 0) refuse(po.id, `Every line on ${po.poNumber} is already received.`);

  await bookReceipts(po, receipts, user.id);
  revalidatePo(poId);
  if (priceNote) notify(po.id, priceNote);
}
