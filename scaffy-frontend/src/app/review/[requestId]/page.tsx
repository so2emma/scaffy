'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Clock, GitCompare, ShieldAlert, XCircle } from 'lucide-react';
import { API } from '../../../constants/api';

interface ChangeRequestDetail {
  requestId: string;
  kind: string;
  status: string;
  clientId: string;
  projectId?: string;
  baseRevision?: string;
  proposedName?: string;
  proposedFramework?: string;
  expiresAt: string;
  createdAt: string;
  decidedAt?: string;
  resultProjectId?: string;
  resultRevision?: string;
  impact?: Record<string, unknown>;
}

export default function ReviewChangeRequestPage() {
  const params = useParams<{ requestId: string }>();
  const router = useRouter();
  const requestId = params?.requestId;

  const [detail, setDetail] = useState<ChangeRequestDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null);

  useEffect(() => {
    if (!requestId) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(`${API}/api/mcp/change-requests/${requestId}`, {
          credentials: 'include',
        });
        if (!active) return;
        if (res.status === 401 || res.status === 403) {
          setError('Please sign in to Scaffy first to review this proposal.');
        } else if (res.status === 404) {
          setError('Change request not found or not owned by your account.');
        } else if (res.ok) {
          setDetail(await res.json());
        } else {
          setError('Unable to load change request.');
        }
      } catch {
        if (active) setError('Network error while loading change request.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [requestId]);

  const handleDecision = async (action: 'approve' | 'reject') => {
    if (!requestId) return;
    setSubmitting(action);
    setError(null);
    try {
      const res = await fetch(`${API}/api/mcp/change-requests/${requestId}/${action}`, {
        method: 'POST',
        credentials: 'include',
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setDetail(body);
      } else {
        setError(body.message || `Failed to ${action} proposal (HTTP ${res.status}).`);
      }
    } catch {
      setError(`Network error while attempting to ${action} proposal.`);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <main className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 p-6 md:p-10">
      <div className="max-w-3xl mx-auto space-y-6">
        <button
          type="button"
          onClick={() => router.push('/')}
          className="inline-flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Scaffy Studio
        </button>

        <header className="flex items-start justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-zinc-500">
              <GitCompare className="w-4 h-4" />
              MCP Change Proposal Review
            </div>
            <h1 className="text-xl font-semibold">
              {detail?.proposedName || 'Proposed Design Change'}
            </h1>
            {detail && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Client: <span className="font-mono">{detail.clientId}</span> · Kind: <span className="font-mono">{detail.kind}</span>
                {detail.baseRevision ? <> · Base revision: <span className="font-mono">{detail.baseRevision}</span></> : null}
              </p>
            )}
          </div>
          {detail && (
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                detail.status === 'PENDING'
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                  : detail.status === 'APPLIED'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                    : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
              }`}
            >
              {detail.status}
            </span>
          )}
        </header>

        {loading && (
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-6 text-sm text-zinc-500">
            Loading proposal details...
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-4 text-sm text-red-800 dark:text-red-200"
          >
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {detail && (
          <section className="space-y-4">
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-3">
              <h2 className="text-sm font-semibold">Impact Summary</h2>
              <pre className="text-xs font-mono bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md p-4 overflow-x-auto whitespace-pre-wrap break-words">
                {JSON.stringify(detail.impact ?? {}, null, 2)}
              </pre>
              <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <Clock className="w-3.5 h-3.5" />
                <span>Expires at: {detail.expiresAt}</span>
              </div>
            </div>

            {detail.status === 'PENDING' ? (
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={submitting !== null}
                  onClick={() => handleDecision('reject')}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-zinc-300 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                >
                  <XCircle className="w-4 h-4" />
                  {submitting === 'reject' ? 'Rejecting...' : 'Reject'}
                </button>
                <button
                  type="button"
                  disabled={submitting !== null}
                  onClick={() => handleDecision('approve')}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-sm font-medium hover:opacity-90 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {submitting === 'approve' ? 'Applying...' : 'Approve & Apply'}
                </button>
              </div>
            ) : (
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-300">
                This proposal is in terminal state <span className="font-mono font-semibold">{detail.status}</span>.
                {detail.resultRevision ? <> Resulting revision: <span className="font-mono">{detail.resultRevision}</span>.</> : null}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
