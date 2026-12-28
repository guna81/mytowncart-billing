// SPDX-License-Identifier: Apache-2.0
import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ title, subtitle, actions, className = "" }: PageHeaderProps) {
  // On phone screens with a back button, the title belongs in that top bar.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById("mobile-title")));
  if (slot && !subtitle && !actions) {
    return createPortal(<h1 className="truncate text-lg font-bold text-gray-900">{title}</h1>, slot);
  }
  return (
    <header className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-6 ${className}`}>
      <div className="min-w-0">
        {slot ? (
          createPortal(<h1 className="truncate text-lg font-bold text-gray-900">{title}</h1>, slot)
        ) : (
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 truncate">{title}</h1>
        )}
        {subtitle ? <div className="mt-1 text-sm text-gray-600">{subtitle}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 flex-shrink-0">{actions}</div> : null}
    </header>
  );
}
