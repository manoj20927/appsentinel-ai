'use client';

import React, { useEffect, useId, useRef } from 'react';

/**
 * Native <dialog> modal following Modern Web Guidance:
 * uses showModal(), autofocus on safe Cancel action, no redundant role="dialog"/aria-modal,
 * and resets returnValue on close.
 */
export function ConfirmDialog({
  open,
  title,
  confirmLabel,
  confirmVariant = 'primary',
  cancelLabel = 'Cancel',
  busy = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  confirmVariant?: 'primary' | 'danger';
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="modal-body">
        <h1 id={titleId} style={{ fontSize: '1.2rem' }}>
          {title}
        </h1>
        {children}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn"
          autoFocus
          disabled={busy}
          onClick={() => dialogRef.current?.close('cancel')}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${confirmVariant === 'danger' ? 'btn-danger' : 'btn-primary'}`}
          disabled={busy}
          onClick={() => void onConfirm()}
        >
          {busy ? 'Processing…' : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
