export type OsmErrorKind = 'rate' | 'timeout' | 'busy' | 'down' | 'network' | 'toolarge' | 'bad';

/** An error with a message that is safe to show to the user as-is */
export class OsmError extends Error {
  constructor(public kind: OsmErrorKind, message: string) {
    super(message);
  }
}
