/** A lookup or configuration problem the model can act on; returned as a tool error. */
export class ResolveError extends Error {}

/** A URL that could not be read, with what the server answered, for callers that react to the reason. */
export class FetchError extends ResolveError {
  constructor(
    message: string,
    readonly reason: { status?: number; /** A redirect that was not followed. */ refusedRedirect?: URL },
  ) {
    super(message);
  }
}
