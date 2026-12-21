"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { roleAtLeast, type Role } from "@/lib/constants";
import { CLOSED_PO_LIST_HREF } from "@/lib/po-status";

interface NavChild {
  href: string;
  label: string;
}

interface NavItem {
  href: string;
  label: string;
  icon: string;
  minRole?: Role;
  /** Indented under this item. Same role gate as the parent. */
  children?: NavChild[];
}

const NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: "▚" },
  { href: "/products", label: "Products", icon: "▦" },
  { href: "/parts", label: "Parts & Inventory", icon: "◲" },
  { href: "/count", label: "Stocktake", icon: "▣", minRole: "OPERATOR" },
  { href: "/production", label: "Production Log", icon: "▶" },
  { href: "/forecast", label: "Forecast", icon: "◷" },
  { href: "/forecast/products", label: "Finished goods", icon: "▦" },
  { href: "/forecast/components", label: "Components", icon: "◲" },
  { href: "/to-order", label: "To-Order", icon: "⤓" },
  {
    href: "/purchase-orders",
    label: "Purchase Orders",
    icon: "▤",
    minRole: "MANAGER",
    children: [{ href: CLOSED_PO_LIST_HREF, label: "Received & Cancelled" }],
  },
  { href: "/suppliers", label: "Suppliers", icon: "☰", minRole: "MANAGER" },
  { href: "/import", label: "Import BOM", icon: "⇪", minRole: "MANAGER" },
  { href: "/settings", label: "Settings & Users", icon: "⚙", minRole: "ADMIN" },
];

function navHrefs(items: NavItem[]): string[] {
  return items.flatMap((item) => [item.href, ...(item.children?.map((child) => child.href) ?? [])]);
}

/** The longest matching nav href wins, so Forecast is not also active on Finished goods. */
function navActive(href: string, pathname: string, hrefs: string[]): boolean {
  if (href === "/") return pathname === "/";
  if (pathname !== href && !pathname.startsWith(`${href}/`)) return false;
  return !hrefs.some(
    (other) => other !== href && other.length > href.length && (pathname === other || pathname.startsWith(`${other}/`)),
  );
}

const linkClass = (active: boolean) =>
  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
    active ? "bg-brand/10 font-medium text-brand" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
  }`;

export function Sidebar({
  user,
  onNavigate,
}: {
  user: { name?: string | null; email?: string | null; role: string };
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const hrefs = navHrefs(NAV);
  const visible = NAV.filter((n) => !n.minRole || roleAtLeast(user.role, n.minRole));

  return (
    <aside className="flex h-full w-full flex-col border-r bg-surface">
      <div className="flex items-center gap-2 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-sm font-bold text-white">U</div>
        <div>
          <div className="text-sm font-semibold leading-tight text-ink">Unite AV</div>
          <div className="text-xs text-muted">Parts &amp; Production</div>
        </div>
      </div>

      <nav className="flex-1 px-2 py-2" aria-label="Primary">
        <ul className="space-y-0.5">
          {visible.map((n) => {
            const active = navActive(n.href, pathname, hrefs);
            return (
              <li key={n.href}>
                <Link href={n.href} onClick={onNavigate} aria-current={active ? "page" : undefined} className={linkClass(active)}>
                  <span className="w-4 text-center text-xs" aria-hidden>
                    {n.icon}
                  </span>
                  {n.label}
                </Link>
                {n.children ? (
                  <ul className="mt-0.5 ml-5 space-y-0.5 border-l pl-1">
                    {n.children.map((child) => {
                      const childActive = navActive(child.href, pathname, hrefs);
                      return (
                        <li key={child.href}>
                          <Link
                            href={child.href}
                            onClick={onNavigate}
                            aria-current={childActive ? "page" : undefined}
                            className={linkClass(childActive)}
                          >
                            {child.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="border-t px-3 py-3">
        <div className="mb-2 px-1">
          <div className="truncate text-sm font-medium text-ink">{user.name || user.email}</div>
          <div className="text-xs capitalize text-muted">{user.role.toLowerCase()}</div>
        </div>
        <button
          onClick={() => signOut({ callbackUrl: "/login" })}
          className="w-full rounded-lg border px-3 py-1.5 text-left text-sm text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          Sign out
        </button>
      </div>
    </aside>
  );
}
