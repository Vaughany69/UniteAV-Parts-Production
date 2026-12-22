"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/rbac";
import { normalizeSupplierId, SUPPLIER_GONE } from "@/lib/price-supplier";
import type { ActionResult } from "@/lib/actions";
import {
  ITEM_SUPPLIER_SCHEMA_MESSAGE,
  isMissingItemSupplierSchema,
  linkItemSupplier,
  syncPrimaryItemSupplier,
} from "@/lib/item-supplier";

function revalidatePart(itemId: string) {
  revalidatePath(`/parts/${itemId}`);
  revalidatePath("/parts");
  revalidatePath("/suppliers");
  revalidatePath("/to-order");
  revalidatePath("/");
}

function schemaOrThrow(error: unknown): ActionResult {
  if (isMissingItemSupplierSchema(error)) return { ok: false, error: ITEM_SUPPLIER_SCHEMA_MESSAGE };
  return { ok: false, error: error instanceof Error ? error.message : "Could not update suppliers." };
}

/** Add a supplier to a part without changing the primary unless the part has none. */
export async function addItemSupplier(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await requireRole("MANAGER");
    const itemId = String(formData.get("itemId") ?? "");
    const supplierId = normalizeSupplierId(String(formData.get("supplierId") ?? ""));
    if (!itemId) return { ok: false, error: "Missing part." };
    if (!supplierId) return { ok: false, error: "Choose a supplier to add." };

    const [item, supplier] = await Promise.all([
      prisma.item.findUnique({ where: { id: itemId }, select: { id: true, type: true } }),
      prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true } }),
    ]);
    if (!item) return { ok: false, error: "Part not found." };
    if (item.type !== "PART") return { ok: false, error: "Suppliers are stored on parts." };
    if (!supplier) return { ok: false, error: SUPPLIER_GONE };

    const existing = await prisma.itemSupplier.findUnique({
      where: { itemId_supplierId: { itemId, supplierId } },
      select: { id: true },
    });
    if (existing) return { ok: false, error: `${supplier.name} is already linked to this part.` };

    await linkItemSupplier({ itemId, supplierId, makePrimaryIfNone: true });
    revalidatePart(itemId);
    return { ok: true, message: `${supplier.name} added.` };
  } catch (e) {
    return schemaOrThrow(e);
  }
}

/** Make a linked supplier the part's primary. The previous primary stays linked. */
export async function makePrimaryItemSupplier(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await requireRole("MANAGER");
    const itemId = String(formData.get("itemId") ?? "");
    const supplierId = normalizeSupplierId(String(formData.get("supplierId") ?? ""));
    if (!itemId || !supplierId) return { ok: false, error: "Missing part or supplier." };

    const link = await prisma.itemSupplier.findUnique({
      where: { itemId_supplierId: { itemId, supplierId } },
      include: { supplier: { select: { name: true } } },
    });
    if (!link) return { ok: false, error: "That supplier is not linked to this part." };

    await prisma.item.update({ where: { id: itemId }, data: { supplierId } });
    await syncPrimaryItemSupplier(itemId, supplierId);
    revalidatePart(itemId);
    return { ok: true, message: `${link.supplier.name} is now the primary supplier.` };
  } catch (e) {
    return schemaOrThrow(e);
  }
}

/**
 * Drop a supplier link. The primary supplier has to be changed or unassigned first,
 * so reorder grouping is never left pointing at a supplier the part no longer lists.
 */
export async function removeItemSupplier(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await requireRole("MANAGER");
    const itemId = String(formData.get("itemId") ?? "");
    const supplierId = normalizeSupplierId(String(formData.get("supplierId") ?? ""));
    if (!itemId || !supplierId) return { ok: false, error: "Missing part or supplier." };

    const [item, link] = await Promise.all([
      prisma.item.findUnique({ where: { id: itemId }, select: { supplierId: true } }),
      prisma.itemSupplier.findUnique({
        where: { itemId_supplierId: { itemId, supplierId } },
        include: { supplier: { select: { name: true } } },
      }),
    ]);
    if (!item) return { ok: false, error: "Part not found." };
    if (!link) return { ok: false, error: "That supplier is not linked to this part." };
    if (item.supplierId === supplierId || link.isPrimary) {
      return {
        ok: false,
        error: `${link.supplier.name} is the primary supplier. Choose a different primary, or unassign it in Planning, before removing it.`,
      };
    }

    await prisma.itemSupplier.delete({ where: { id: link.id } });
    revalidatePart(itemId);
    return { ok: true, message: `${link.supplier.name} removed.` };
  } catch (e) {
    return schemaOrThrow(e);
  }
}
