import { redirect } from "next/navigation";

export const metadata = {
  title: "Overview",
};

export default function PersonalPage(): never {
  redirect("/");
}
