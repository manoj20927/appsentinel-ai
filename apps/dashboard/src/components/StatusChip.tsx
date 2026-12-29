import React from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  Info,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

export function StatusChip({
  value,
  label,
}: {
  value: string;
  label?: string;
}) {
  const key = value.toUpperCase();
  const display = label ?? value.replaceAll('_', ' ');

  if (
    key === 'PASS_WITHIN_TESTED_SCOPE' ||
    key === 'COMPLETED' ||
    key === 'ACTIVE' ||
    key === 'PAID' ||
    key === 'EXECUTED_PASS' ||
    key === 'RESOLVED_VERIFIED' ||
    key === 'QUARANTINED_OK'
  ) {
    return (
      <span className="chip chip-success">
        <CheckCircle2 size={13} aria-hidden="true" />
        <span>{display}</span>
      </span>
    );
  }

  if (
    key === 'BLOCK' ||
    key === 'CRITICAL' ||
    key === 'HIGH' ||
    key === 'FAILED' ||
    key === 'REJECTED' ||
    key === 'PAYMENT_FAILED' ||
    key === 'SUSPENDED' ||
    key === 'REOPENED' ||
    key === 'EXECUTED_FAIL' ||
    key === 'ERROR'
  ) {
    return (
      <span className="chip chip-danger">
        {key === 'CRITICAL' || key === 'BLOCK' ? (
          <AlertOctagon size={13} aria-hidden="true" />
        ) : (
          <XCircle size={13} aria-hidden="true" />
        )}
        <span>{display}</span>
      </span>
    );
  }

  if (
    key === 'REVIEW' ||
    key === 'MEDIUM' ||
    key === 'PARTIAL' ||
    key === 'PAST_DUE' ||
    key === 'GRACE_RESTRICTED' ||
    key === 'CANCEL_AT_PERIOD_END' ||
    key === 'NOT_RETESTED' ||
    key === 'EXISTING' ||
    key === 'SKIPPED'
  ) {
    return (
      <span className="chip chip-warning">
        <AlertTriangle size={13} aria-hidden="true" />
        <span>{display}</span>
      </span>
    );
  }

  if (key === 'RUNNING' || key === 'QUEUED' || key === 'REPORTING' || key === 'CHECKOUT_PENDING' || key === 'NEW') {
    return (
      <span className="chip chip-info">
        <Clock size={13} aria-hidden="true" />
        <span>{display}</span>
      </span>
    );
  }

  if (key === 'LOW' || key === 'INFO' || key === 'FREE' || key === 'TRIALING') {
    return (
      <span className="chip chip-info">
        <Info size={13} aria-hidden="true" />
        <span>{display}</span>
      </span>
    );
  }

  if (key === 'INCOMPLETE' || key === 'UNSUPPORTED' || key === 'CANCELLED' || key === 'EXPIRED') {
    return (
      <span className="chip chip-neutral">
        <HelpCircle size={13} aria-hidden="true" />
        <span>{display}</span>
      </span>
    );
  }

  return (
    <span className="chip chip-neutral">
      <ShieldAlert size={13} aria-hidden="true" />
      <span>{display}</span>
    </span>
  );
}
