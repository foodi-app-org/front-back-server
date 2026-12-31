/**
 * Safely convert response.body (string | object | AsyncIterable | { string }) to a string.
 * Handles multipart/async iterable responses and falls back to toString().
 *
 * @param body - any value returned by Apollo's executeHTTPGraphQLRequest
 * @returns Promise<string> resolved textual representation
 */
export const bodyToString = async (body: unknown): Promise<string> => {
    if (body == null) return ''

    if (typeof body === 'string') return body

    if (typeof body === 'object' && 'string' in body && typeof body.string === 'string') return body.string

    if (typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
        let acc = ''

        // consume async iterable

        for await (const chunk of body as AsyncIterable<unknown>) {
            if (typeof chunk === 'string') {
                acc += chunk
            } else {
                try {
                    acc += JSON.stringify(chunk) ?? String(chunk)
                } catch {
                    acc += String(chunk)
                }
            }
        }

        return acc
    }

    try {
        return JSON.stringify(body) ?? String(body)
    } catch {
        return String(body)
    }
}
