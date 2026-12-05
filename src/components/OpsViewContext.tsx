"use client";

import { createContext, type ReactNode } from "react";

export const OpsViewContext = createContext(false);

export function OpsViewProvider({
  canViewOps,
  children,
}: {
  canViewOps: boolean;
  children: ReactNode;
}) {
  return <OpsViewContext.Provider value={canViewOps}>{children}</OpsViewContext.Provider>;
}
