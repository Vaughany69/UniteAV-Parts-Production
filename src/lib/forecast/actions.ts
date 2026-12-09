"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/rbac";
import { loadBomTree } from "@/lib/bom/rollup";
import { explodeProductQty } from "@/lib/forecast/explode";
import {
  isInHorizon,
  parseMonthKey,
  type YearMonth,
} from "@/lib/forecast/horizon";
import { FORECAST_SCHEMA_MESSAGE, isMissingForecastSchema } from "@/lib/forecast/schema-error";
import type { ForecastResult } from "@/lib/forecast/types";

const MAX_QTY = 1_000_000;
const MAX_NOTE = 500;

function revalidateForecast(id?: string) {
  revalidatePath("/forecast");
  if (id) revalidatePath(`/forecast/${id}`);
}

/**
 * Send the browser to the forecast again instead of waiting on the action
 * payload to refresh the page. A returned result plus revalidatePath sometimes
 * leaves the button on "Working…" after the write has already committed, and a
 * second click would add the quantity again.
 */
function go(id: string, notice: string): never {
  revalidateForecast(id);
  redirect(`/forecast/${id}?notice=${notice}`);
}

function prismaCode(error: unknown): string | null {
  return error instanceof Prisma.PrismaClientKnownRequestError ? error.code : null;
}

function isNextControlFlow(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("digest" in error)) return false;
  const digest = String((error as { digest: unknown }).digest);
  return digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_NOT_FOUND");
}

function actionError(error: unknown, fallback: string): ForecastResult {
  unstable_rethrow(error);
  if (isNextControlFlow(error)) throw error;
  if (isMissingForecastSchema(error)) return { ok: false, error: FORECAST_SCHEMA_MESSAGE };
  const code = prismaCode(error);
  if (code === "P2002") return { ok: false, error: "That was just saved by someone else. Reload and try again." };
  if (code === "P2003") return { ok: false, error: "That part or product is no longer in the catalogue." };
  if (code === "P2025") return { ok: false, error: "That forecast no longer exists." };
  // requireRole throws a short plain Error. Prisma errors are not shown raw —
  // their text can include the query.
  if (error instanceof Error && !(error instanceof Prisma.PrismaClientKnownRequestError)) {
    if (error.message.length > 0 && error.message.length < 200 && !error.message.includes("\n")) {
      return { ok: false, error: error.message };
    }
  }
  console.error("Forecast action failed", code ?? (error instanceof Error ? error.name : "unknown"));
  return { ok: false, error: fallback };
}

function noteOf(value: FormDataEntryValue | null): { ok: true; note: string | null } | { ok: false; error: string } {
  const note = String(value ?? "").trim();
  if (note.length > MAX_NOTE) return { ok: false, error: `Note is limited to ${MAX_NOTE} characters.` };
  return { ok: true, note: note || null };
}

function qtyOf(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function rejectQty(qty: number | null, zeroMeans: "reject" | "remove"): string | null {
  if (qty == null) return "Enter a valid quantity.";
  if (qty < 0) return "Quantity can't be negative.";
  if (qty === 0 && zeroMeans === "reject") return "Quantity must be greater than 0.";
  if (qty > MAX_QTY) return `Quantity must be ${MAX_QTY.toLocaleString("en-AU")} or less.`;
  return null;
}

/** A new forecast may only land inside the horizon. An existing one may keep its month. */
function monthForSave(raw: string, existing: YearMonth | null, now: Date): YearMonth | { error: string } {
  const ym = parseMonthKey(raw);
  if (!ym) return { error: "Choose a month." };
  if (isInHorizon(ym, now)) return ym;
  if (existing && existing.year === ym.year && existing.month === ym.month) return ym;
  return { error: "Choose a month in the current six-month horizon." };
}

async function nextForecastNumber(): Promise<string> {
  const last = await prisma.forecastOrder.findFirst({
    where: { number: { startsWith: "FC-" } },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  const n = last ? Number(last.number.slice(3)) || 0 : 0;
  return `FC-${(n + 1).toString().padStart(4, "0")}`;
}

export async function createForecast(_prev: ForecastResult | null, formData: FormData): Promise<ForecastResult> {
  try {
    const user = await requireRole("OPERATOR");
    const now = new Date();
    const month = monthForSave(String(formData.get("month") ?? ""), null, now);
    if ("error" in month) return { ok: false, error: month.error };
    const note = noteOf(formData.get("note"));
    if (!note.ok) return note;

    let createdId = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const order = await prisma.forecastOrder.create({
          data: {
            number: await nextForecastNumber(),
            year: month.year,
            month: month.month,
            note: note.note,
            userId: user.id,
          },
          select: { id: true },
        });
        createdId = order.id;
        break;
      } catch (error) {
        if (attempt === 0 && prismaCode(error) === "P2002") continue;
        throw error;
      }
    }

    revalidateForecast(createdId);
    redirect(`/forecast/${createdId}`);
  } catch (error) {
    return actionError(error, "Could not create the forecast.");
  }
}

export async function updateForecastHeader(
  _prev: ForecastResult | null,
  formData: FormData,
): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const id = String(formData.get("forecastId") ?? "");
    const existing = await prisma.forecastOrder.findUnique({
      where: { id },
      select: { year: true, month: true },
    });
    if (!existing) return { ok: false, error: "That forecast no longer exists." };

    const month = monthForSave(String(formData.get("month") ?? ""), existing, new Date());
    if ("error" in month) return { ok: false, error: month.error };
    const note = noteOf(formData.get("note"));
    if (!note.ok) return note;

    await prisma.forecastOrder.update({
      where: { id },
      data: { year: month.year, month: month.month, note: note.note },
    });
    go(id, "header");
  } catch (error) {
    return actionError(error, "Could not update the forecast.");
  }
}

async function replaceSourceLines(
  sourceId: string,
  forecastId: string,
  qty: number,
  lines: { itemId: string; qty: number }[],
) {
  await prisma.$transaction(async (tx) => {
    await tx.forecastSource.update({ where: { id: sourceId }, data: { qty } });
    await tx.forecastLine.deleteMany({ where: { sourceId } });
    if (lines.length > 0) {
      await tx.forecastLine.createMany({
        data: lines.map((line) => ({ forecastId, itemId: line.itemId, qty: line.qty, sourceId })),
      });
    }
    await tx.forecastOrder.update({ where: { id: forecastId }, data: { updatedAt: new Date() } });
  });
}

export async function addForecastProduct(
  _prev: ForecastResult | null,
  formData: FormData,
): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecastId = String(formData.get("forecastId") ?? "");
    const productItemId = String(formData.get("productItemId") ?? "");
    const added = qtyOf(formData.get("qty"));
    const qtyError = rejectQty(added, "reject");
    if (qtyError || added == null) return { ok: false, error: qtyError ?? "Enter a quantity." };
    if (!productItemId) return { ok: false, error: "Choose a product or board." };

    const [forecast, item, tree] = await Promise.all([
      prisma.forecastOrder.findUnique({ where: { id: forecastId }, select: { id: true } }),
      prisma.item.findUnique({
        where: { id: productItemId },
        select: { id: true, name: true, partNumber: true, type: true, active: true },
      }),
      loadBomTree(),
    ]);
    if (!forecast) return { ok: false, error: "That forecast no longer exists." };
    if (!item) return { ok: false, error: "That product no longer exists." };
    if (!item.active) return { ok: false, error: `${item.partNumber} is archived.` };
    if (item.type !== "PRODUCT" && item.type !== "ASSEMBLY") {
      return { ok: false, error: `${item.partNumber} is a part. Add it directly instead of exploding it.` };
    }

    const existing = await prisma.forecastSource.findUnique({
      where: { forecastId_productItemId: { forecastId, productItemId } },
      select: { id: true, qty: true },
    });
    const qty = (existing?.qty ?? 0) + added;
    const lines = explodeProductQty(tree, productItemId, qty);
    if (!lines) {
      return {
        ok: false,
        error: `${item.partNumber} has no bill of materials. Import its BOM, or add the parts directly.`,
      };
    }

    if (existing) {
      await replaceSourceLines(existing.id, forecastId, qty, lines);
    } else {
      await prisma.$transaction(async (tx) => {
        const source = await tx.forecastSource.create({
          data: { forecastId, productItemId, qty },
          select: { id: true },
        });
        await tx.forecastLine.createMany({
          data: lines.map((line) => ({ forecastId, itemId: line.itemId, qty: line.qty, sourceId: source.id })),
        });
        await tx.forecastOrder.update({ where: { id: forecastId }, data: { updatedAt: new Date() } });
      });
    }

    go(forecastId, existing ? "rebuilt" : "product");
  } catch (error) {
    return actionError(error, "Could not add that product.");
  }
}

export async function updateForecastProduct(
  _prev: ForecastResult | null,
  formData: FormData,
): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecastId = String(formData.get("forecastId") ?? "");
    const sourceId = String(formData.get("sourceId") ?? "");
    const qty = qtyOf(formData.get("qty"));
    const qtyError = rejectQty(qty, "reject");
    if (qtyError || qty == null) return { ok: false, error: qtyError ?? "Enter a quantity." };

    const source = await prisma.forecastSource.findFirst({
      where: { id: sourceId, forecastId },
      select: { id: true, productItemId: true, product: { select: { name: true, partNumber: true, active: true } } },
    });
    if (!source) return { ok: false, error: "That product is no longer on the forecast." };
    if (!source.product.active) {
      return { ok: false, error: `${source.product.partNumber} is archived, so its parts were not rebuilt.` };
    }

    const tree = await loadBomTree();
    const lines = explodeProductQty(tree, source.productItemId, qty);
    if (!lines) {
      return {
        ok: false,
        error: `${source.product.partNumber} has no bill of materials anymore. Remove it, or add the parts directly.`,
      };
    }

    await replaceSourceLines(source.id, forecastId, qty, lines);
    go(forecastId, "rebuilt");
  } catch (error) {
    return actionError(error, "Could not rebuild those parts.");
  }
}

export async function removeForecastProduct(
  _prev: ForecastResult | null,
  formData: FormData,
): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecastId = String(formData.get("forecastId") ?? "");
    const sourceId = String(formData.get("sourceId") ?? "");
    const source = await prisma.forecastSource.findFirst({
      where: { id: sourceId, forecastId },
      select: { id: true, product: { select: { name: true } } },
    });
    if (!source) return { ok: false, error: "That product is no longer on the forecast." };

    // Lines go first. The source's own delete would only null their sourceId and
    // leave the quantities behind, which is what we want when the catalogue item
    // itself is removed — not when somebody takes the product off the forecast.
    await prisma.$transaction(async (tx) => {
      await tx.forecastLine.deleteMany({ where: { sourceId } });
      await tx.forecastSource.delete({ where: { id: sourceId } });
      await tx.forecastOrder.update({ where: { id: forecastId }, data: { updatedAt: new Date() } });
    });
    go(forecastId, "removed");
  } catch (error) {
    return actionError(error, "Could not remove that product.");
  }
}

export async function addForecastPart(_prev: ForecastResult | null, formData: FormData): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecastId = String(formData.get("forecastId") ?? "");
    const partNumber = String(formData.get("partNumber") ?? "").trim();
    const added = qtyOf(formData.get("qty"));
    const qtyError = rejectQty(added, "reject");
    if (qtyError || added == null) return { ok: false, error: qtyError ?? "Enter a quantity." };
    if (!partNumber) return { ok: false, error: "Enter a part number." };

    const [forecast, item] = await Promise.all([
      prisma.forecastOrder.findUnique({ where: { id: forecastId }, select: { id: true } }),
      prisma.item.findUnique({
        where: { partNumber },
        select: { id: true, partNumber: true, name: true, type: true, active: true },
      }),
    ]);
    if (!forecast) return { ok: false, error: "That forecast no longer exists." };
    if (!item) return { ok: false, error: `No part numbered ${partNumber}.` };
    if (!item.active) return { ok: false, error: `${item.partNumber} is archived.` };
    if (item.type !== "PART") {
      return {
        ok: false,
        error: `${item.partNumber} is ${item.type === "ASSEMBLY" ? "an SMD board" : "a product"}. Add it with “Add from a product” so its BOM is exploded.`,
      };
    }

    const existing = await prisma.forecastLine.findFirst({
      where: { forecastId, itemId: item.id, sourceId: null },
      select: { id: true, qty: true },
    });
    const qty = (existing?.qty ?? 0) + added;
    if (qty > MAX_QTY) return { ok: false, error: `Quantity must be ${MAX_QTY.toLocaleString("en-AU")} or less.` };

    await prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.forecastLine.update({ where: { id: existing.id }, data: { qty } });
      } else {
        await tx.forecastLine.create({ data: { forecastId, itemId: item.id, qty, sourceId: null } });
      }
      await tx.forecastOrder.update({ where: { id: forecastId }, data: { updatedAt: new Date() } });
    });
    go(forecastId, "part");
  } catch (error) {
    return actionError(error, "Could not add that part.");
  }
}

export async function updateForecastLines(
  _prev: ForecastResult | null,
  formData: FormData,
): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecastId = String(formData.get("forecastId") ?? "");
    const forecast = await prisma.forecastOrder.findUnique({
      where: { id: forecastId },
      select: { lines: { select: { id: true, qty: true } } },
    });
    if (!forecast) return { ok: false, error: "That forecast no longer exists." };

    const updates: { id: string; qty: number }[] = [];
    const removals: string[] = [];
    let posted = 0;
    for (const line of forecast.lines) {
      const raw = formData.get(`qty_${line.id}`);
      if (raw == null) continue;
      posted++;
      const qty = qtyOf(raw);
      const qtyError = rejectQty(qty, "remove");
      if (qtyError || qty == null) return { ok: false, error: qtyError ?? "Enter a valid quantity." };
      if (qty === 0) removals.push(line.id);
      else if (Math.abs(qty - line.qty) > 1e-9) updates.push({ id: line.id, qty });
    }
    if (posted === 0) return { ok: false, error: "Nothing to save." };
    if (updates.length === 0 && removals.length === 0) return { ok: true, message: "No changes." };

    await prisma.$transaction(async (tx) => {
      if (removals.length > 0) {
        await tx.forecastLine.deleteMany({ where: { forecastId, id: { in: removals } } });
      }
      for (const update of updates) {
        await tx.forecastLine.update({ where: { id: update.id }, data: { qty: update.qty } });
      }
      await tx.forecastOrder.update({ where: { id: forecastId }, data: { updatedAt: new Date() } });
    });
    go(forecastId, "saved");
  } catch (error) {
    return actionError(error, "Could not save those quantities.");
  }
}

export async function deleteForecast(forecastId: string): Promise<ForecastResult> {
  try {
    await requireRole("OPERATOR");
    const forecast = await prisma.forecastOrder.findUnique({
      where: { id: forecastId },
      select: { number: true },
    });
    if (!forecast) return { ok: false, error: "That forecast no longer exists." };
    // Lines and sources cascade. Nothing else references a forecast.
    await prisma.forecastOrder.delete({ where: { id: forecastId } });
    revalidateForecast();
    return { ok: true, message: `Deleted ${forecast.number}.` };
  } catch (error) {
    return actionError(error, "Could not delete the forecast.");
  }
}
