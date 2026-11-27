import type { Metadata } from "next";
import { CompaniesManager } from "@/components/companies/companies-manager";

export const metadata: Metadata = {
  title: "Companies",
};

export default function CompaniesPage() {
  return <CompaniesManager />;
}

