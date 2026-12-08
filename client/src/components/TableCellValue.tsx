'use client';

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Maximize2, X } from 'lucide-react';

interface TableCellValueProps {
  value: string;
  columnLabel: string;
  isPrimaryKey?: boolean;
  maxLength?: number;
}

export default function TableCellValue({
  value,
  columnLabel,
  isPrimaryKey = false,
  maxLength = 44
}: TableCellValueProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const isLong = value.length > maxLength;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored if blocked
    }
  };

  if (isPrimaryKey) {
    return (
      <span
        title={isLong ? value : undefined}
        className="inline-block max-w-[180px] truncate align-middle font-mono text-[10px] bg-indigo-55 border border-indigo-200 text-indigo-700 font-bold px-2 py-0.5 rounded-lg shadow-xs"
      >
        {value}
      </span>
    );
  }

  if (!isLong) {
    return <span>{value}</span>;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        title={`${value}\n\nClick to read full text`}
        className="group inline-flex items-center gap-1.5 max-w-[240px] sm:max-w-[280px] text-left align-middle cursor-pointer rounded-md hover:bg-indigo-50/70 px-1.5 py-0.5 -mx-1.5 transition-colors"
      >
        <span className="truncate block">{value}</span>
        <Maximize2 className="h-3 w-3 text-slate-400 group-hover:text-indigo-600 shrink-0 opacity-70 group-hover:opacity-100" />
      </button>

      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setModalOpen(false)}
          >
            <div
              className="bg-white border border-card-border rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-3.5 border-b border-card-border bg-slate-50 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                    Full Field Value
                  </div>
                  <h3 className="text-sm font-black text-text-main truncate">{columnLabel}</h3>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-card-border text-xs font-bold text-text-main cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-indigo-600" />
                        Copy
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    aria-label="Close modal"
                    className="p-1.5 rounded-xl text-text-muted hover:text-text-main hover:bg-slate-200/60 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="p-5 max-h-[60vh] overflow-y-auto">
                <p className="text-sm text-text-main leading-relaxed whitespace-pre-wrap break-words select-text font-medium">
                  {value}
                </p>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
