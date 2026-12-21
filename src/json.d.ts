/**
 * Narrow JSON.parse from `any` to `unknown` so untrusted JSON cannot flow into
 * typed values without runtime validation.
 */
interface JSON {
  parse(text: string, reviver?: (this: any, key: string, value: any) => any): unknown;
}
