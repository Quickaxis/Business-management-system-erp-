import {
  Bell,
  Building2,
  CheckSquare,
  FileText,
  FolderKanban,
  History,
  Home,
  IndianRupee,
  LayoutDashboard,
  PieChart,
  Repeat,
  Settings,
  ShieldCheck,
  Target,
  Trash2,
  User,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
}

export const DESKTOP_PRIMARY_NAV: NavItem[] = [
  { id: "overview", label: "Overview", href: "/", icon: LayoutDashboard },
  { id: "companies", label: "Companies", href: "/companies", icon: Building2 },
  { id: "people", label: "People", href: "/people", icon: Users },
  { id: "money", label: "Money", href: "/money", icon: IndianRupee },
  { id: "leads", label: "Leads", href: "/leads", icon: Target },
  { id: "projects", label: "Projects", href: "/projects", icon: FolderKanban },
  { id: "budgets", label: "Budgets", href: "/budgets", icon: Wallet },
  { id: "approvals", label: "Approvals", href: "/approvals", icon: ShieldCheck },
  { id: "recurring", label: "Recurring", href: "/recurring", icon: Repeat },
  { id: "tasks", label: "Tasks", href: "/tasks", icon: CheckSquare },
  { id: "documents", label: "Documents", href: "/documents", icon: FileText },
  { id: "reports", label: "Reports", href: "/reports", icon: PieChart },
  { id: "notifications", label: "Notifications", href: "/notifications", icon: Bell },
  { id: "activity", label: "Activity", href: "/activity", icon: History },
];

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

export const MOBILE_MORE_NAV: NavItem[] = [
  { id: "companies", label: "Companies", href: "/companies", icon: Building2 },
  { id: "personal", label: "Personal", href: "/personal", icon: User },
  { id: "leads", label: "Leads", href: "/leads", icon: Target },
  { id: "projects", label: "Projects", href: "/projects", icon: FolderKanban },
  { id: "budgets", label: "Budgets", href: "/budgets", icon: Wallet },
  { id: "approvals", label: "Approvals", href: "/approvals", icon: ShieldCheck },
  { id: "recurring", label: "Recurring", href: "/recurring", icon: Repeat },
  { id: "tasks", label: "Tasks", href: "/tasks", icon: CheckSquare },
  { id: "documents", label: "Documents", href: "/documents", icon: FileText },
  { id: "reports", label: "Reports", href: "/reports", icon: PieChart },
  { id: "notifications", label: "Notifications", href: "/notifications", icon: Bell },
  { id: "activity", label: "Activity", href: "/activity", icon: History },
  { id: "recycle-bin", label: "Recycle Bin", href: "/recycle-bin", icon: Trash2 },
  { id: "settings", label: "Settings", href: "/settings", icon: Settings },
];
