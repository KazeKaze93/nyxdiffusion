/** An answer of the server that was not ok, with its status: what is gone (404) is told from a request that failed. */
export class Refused extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** The server answered that it does not have it, as after a restart; any other error says nothing of that. */
export const isGone = (error: unknown) => error instanceof Refused && error.status === 404
