import { request } from './api';

export interface QuoteSetSummary {
  quoteSetCode: string;
  jobCount: number;
  lastUploadedUtc: string | null;
}

export interface QuoteJobUploadRow {
  customer: string | null;
  fromAddress: string | null;
  toAddress: string | null;
  // Postcodes are text: AU 08xx keeps its leading zero.
  fromPostCode: string | null;
  toPostCode: string | null;
  fromSuburb: string | null;
  toSuburb: string | null;
  fromState: string | null;
  toState: string | null;
  toCompany: string | null;
  toContact: string | null;
  items: number | null;
  reference: string | null;
  weightKg: number | null;
  windowStart: string | null;   // "HH:mm:ss"
  windowEnd: string | null;
  isPickup: boolean;
}

export interface QuoteUploadBody {
  quoteSetCode: string;
  rows: QuoteJobUploadRow[];
}

export interface QuoteUploadResult {
  quoteSetCode: string;
  rowsUploaded: number;
}

/** Staffing estimate only; prices come from /quote/price. */
export interface QuoteSimulateBody {
  quoteSetCode: string;
  maxStopsPerRun: number;
  targetUtilisationPct: number;
}

export interface QuoteSimulateResult {
  quoteSetCode: string;
  jobCount: number;
  driversRequired: number;
  avgShiftHours: number;
}

export interface QuotePriceBody {
  quoteSetCode: string;
  clientId: number;
  speedId: number;
  vehicleSizeId: number | null;
  rateAt: string; // "YYYY-MM-DDTHH:mm:ss", tenant wall-clock
  retryFailedOnly?: boolean;
}

export interface QuotePriceStarted {
  quoteSetCode: string;
  total: number;
}

export interface QuoteJobResult {
  quoteJobId: number;
  customer: string | null;
  toAddress: string | null;
  toSuburb: string | null;
  toPostCode: string | null;
  toContact: string | null;
  amount: number | null;
  speedId: number | null;
  error: string | null;
  pending: boolean;
}

export interface QuoteResultsSummary {
  total: number;
  priced: number;
  failed: number;
  pending: number;
  totalAmount: number;
  averageAmount: number;
  /** Jobs queued by a run that is still in flight (not just unpriced). */
  running: number;
}

export interface QuoteSetResults {
  summary: QuoteResultsSummary;
  jobs: QuoteJobResult[];
}

export const quoteService = {
  getSets: () => request<{ response: QuoteSetSummary[] }>('/quote/sets'),

  upload: (body: QuoteUploadBody) =>
    request<{ response: QuoteUploadResult }>('/quote/upload', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  simulate: (body: QuoteSimulateBody) =>
    request<{ response: QuoteSimulateResult }>('/quote/simulate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  price: (body: QuotePriceBody) =>
    request<{ response: QuotePriceStarted }>('/quote/price', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getJobs: (quoteSetCode: string) =>
    request<{ response: QuoteSetResults }>(`/quote/sets/${encodeURIComponent(quoteSetCode)}/jobs`),

  deleteSet: (quoteSetCode: string) =>
    request<{ response: { quoteSetCode: string; deleted: number } }>(
      `/quote/sets/${encodeURIComponent(quoteSetCode)}`,
      { method: 'DELETE' }),
};
