import {
  Bell,
  Building2,
  CheckSquare,
  FileText,
  History,
  Home,
  IndianRupee,
  LayoutDashboard,
  PieChart,
  Repeat,
  Settings,
  Target,
  Trash2,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
}

export interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

export interface SidebarAttentionCounts {
  pendingTasksCount: number;
  attentionLeadsCount: number;
}

export function isNavHrefActive(pathname: string, href: string): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function formatAttentionBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) {
    return null;
  }
  const rounded = Math.floor(count);
  if (rounded <= 0) return null;
  return rounded > 99 ? "99+" : String(rounded);
}

export const DESKTOP_NAV_GROUPS: NavGroup[] = [
  {
    id: "workspace",
    label: "Workspace",
    items: [
      { id: "overview", label: "Overview", href: "/", icon: LayoutDashboard },
      { id: "companies", label: "Companies", href: "/companies", icon: Building2 },
      { id: "tasks", label: "Tasks", href: "/tasks", icon: CheckSquare },
    ],
  },
  {
    id: "crm",
    label: "CRM",
    items: [
      { id: "people", label: "People", href: "/people", icon: Users },
      { id: "leads", label: "Leads", href: "/leads", icon: Target },
    ],
  },
  {
    id: "finance",
    label: "Finance",
    items: [
      { id: "money", label: "Money", href: "/money", icon: IndianRupee },
      { id: "recurring", label: "Recurring", href: "/recurring", icon: Repeat },
      { id: "reports", label: "Reports", href: "/reports", icon: PieChart },
    ],
  },
  {
    id: "operations",
    label: "Operations",
    items: [
      { id: "documents", label: "Documents", href: "/documents", icon: FileText },
      { id: "notifications", label: "Notifications", href: "/notifications", icon: Bell },
      { id: "activity", label: "Activity", href: "/activity", icon: History },
    ],
  },
];

export const DESKTOP_PRIMARY_NAV: NavItem[] = DESKTOP_NAV_GROUPS.flatMap(
  (group) => group.items,
);

export const DESKTOP_BOTTOM_NAV: NavItem[] = [
  { id: "recycle-bin", label: "Recycle Bin", href: "/recycle-bin", icon: Trash2 },
  { id: "settings", label: "Settings", href: "/settings", icon: Settings },
];

export const MOBILE_PRIMARY_NAV: NavItem[] = [
  { id: "home", label: "Home", href: "/", icon: Home },
  { id: "people", label: "People", href: "/people", icon: Users },
  // Center slot is the raised Quick Add action button
  { id: "money", label: "Money", href: "/money", icon: IndianRupee },
  // Rightmost slot opens the More drawer
];

export const MOBILE_MORE_NAV_GROUPS: NavGroup[] = [
  {
    id: "workspace",
    label: "Workspace",
    items: [
      { id: "personal", label: "Personal", href: "/personal", icon: User },
      { id: "tasks", label: "Tasks", href: "/tasks", icon: CheckSquare },
    ],
  },
  {
    id: "crm",
    label: "CRM",
    items: [{ id: "leads", label: "Leads", href: "/leads", icon: Target }],
  },
  {
    id: "finance",
    label: "Finance",
    items: [
      { id: "recurring", label: "Recurring", href: "/recurring", icon: Repeat },
      { id: "reports", label: "Reports", href: "/reports", icon: PieChart },
    ],
  },
  {
    id: "operations",
    label: "Operations",
    items: [
      { id: "documents", label: "Documents", href: "/documents", icon: FileText },
      { id: "activity", label: "Activity", href: "/activity", icon: History },
      { id: "recycle-bin", label: "Recycle Bin", href: "/recycle-bin", icon: Trash2 },
    ],
  },
];

export const MOBILE_MORE_NAV: NavItem[] = MOBILE_MORE_NAV_GROUPS.flatMap(
  (group) => group.items,
);
