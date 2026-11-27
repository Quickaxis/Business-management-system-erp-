import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Merges Tailwind CSS classes safely while preserving conditional expressions.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

