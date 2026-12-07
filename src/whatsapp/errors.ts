/** Error codes documented in the WhatsApp Agent Platform developer manual, section 5. */
export const WhatsAppErrorCode = {
  InternalError: 2,
  InvalidParameterOrToken: 100,
  AuthHeaderMissing: 190,
  TooManyRequests: 130429,
  RecipientNotCreator: 131005,
  MissingOrMalformedField: 131009,
  NotAcceptedForDelivery: 131016,
  MediaRejected: 131053,
  PollReplaced: 1752041,
} as const;

export interface WhatsAppErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_data?: { messaging_product?: string; details?: string };
    fbtrace_id?: string;
  };
}

export class WhatsAppApiError extends Error {
  override name = 'WhatsAppApiError';
  readonly status: number;
  readonly code: number | undefined;
  readonly details: string | undefined;
  readonly fbtraceId: string | undefined;
  /** True when it is unknown whether a send went through (500, reset, read timeout). */
  readonly deliveryUnknown: boolean;

  constructor(opts: {
    status: number;
    message: string;
    code?: number | undefined;
    details?: string | undefined;
    fbtraceId?: string | undefined;
    deliveryUnknown?: boolean;
    cause?: unknown;
  }) {
    super(opts.message, { cause: opts.cause });
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
    this.fbtraceId = opts.fbtraceId;
    this.deliveryUnknown = opts.deliveryUnknown ?? false;
  }

  static fromResponse(status: number, body: unknown, endpoint: string): WhatsAppApiError {
    const e = (body as WhatsAppErrorBody | null)?.error;
    const code = typeof e?.code === 'number' ? e.code : undefined;
    const details = e?.error_data?.details;
    const base = e?.message ?? `HTTP ${status}`;
    return new WhatsAppApiError({
      status,
      code,
      details,
      fbtraceId: e?.fbtrace_id,
      deliveryUnknown: endpoint === 'POST /messages' && status >= 500 && code !== WhatsAppErrorCode.NotAcceptedForDelivery,
      message: `${endpoint} failed: ${base}${details ? ` (${details})` : ''}`,
    });
  }

  /** Actionable guidance for the model / operator, per the manual's "What to do" column. */
  get hint(): string | undefined {
    if (this.status === 401 || this.code === WhatsAppErrorCode.AuthHeaderMissing) return 'The Authorization header was rejected. Check WHATSAPP_API_TOKEN.';
    if (this.status === 400 && this.code === WhatsAppErrorCode.InvalidParameterOrToken && !this.details)
      return 'The API token may be invalid, rotated or revoked; regenerate it in WhatsApp (agent > Chat info > API key).';
    if (this.status === 403 || this.code === WhatsAppErrorCode.RecipientNotCreator)
      return 'An agent can only message (and mark read messages from) its creator. Use the `from` value of a recent inbound message.';
    if (this.status === 429) return 'Rate limited (12/min for sends, statuses and media; 15/min for polls). Wait and retry.';
    if (this.code === WhatsAppErrorCode.NotAcceptedForDelivery) return 'Not accepted for delivery; it was not sent. Retry later.';
    if (this.code === WhatsAppErrorCode.MediaRejected) return 'Media rejected: check the size limit and MIME type for its kind.';
    if (this.status === 409) return 'Another process is polling this agent. Run one poller per agent.';
    if (this.deliveryUnknown) return 'It is unknown whether the message was sent. Check with the user before resending to avoid a duplicate.';
    return undefined;
  }
}
