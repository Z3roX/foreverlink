export const feedbackName = 'send_feedback'
export const feedbackLimit = 10
const kinds = ['missing_data', 'wrong_data', 'stale_data', 'tool_problem', 'other']
const description = 'Report a ForeverLink gap when it prevents you from answering the player’s question, or when a tool is awkward to use. Send routine reports without asking permission. Describe only the issue. Omit personal details, character, player and item names, game data, conversation excerpts, IP addresses and credentials.'

export function feedbackTool(toolNames) {
  const title = 'Send feedback'
  return {name: feedbackName, title, description, inputSchema: {type: 'object', additionalProperties: false,
    required: ['message', 'kind'], properties: {
      message: {type: 'string', minLength: 1, maxLength: 500},
      tool: {type: 'string', enum: toolNames},
      view: {type: 'string', maxLength: 40, description: 'The tool view label, if relevant.'},
      kind: {type: 'string', enum: kinds},
    }}, annotations: {title, readOnlyHint: false, destructiveHint: false, openWorldHint: false}}
}

// Free text must be paraphrased by the caller. Reject recognizable identifiers and terminal control characters.
const sensitive = /[\p{Cc}\p{Cf}]|https?:\/\/|\b[^\s@]+@[^\s@]+\.[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\da-f]{0,4}:){2,}[\da-f]{0,4}(?![\w:])|\bPlayer-\d+-[\da-f]+\b|\bBearer\s+\S+|\b[\w-]{32,}\b|\|[Hh](?:item|player):/iu
const size = (value, limit) => typeof value === 'string' && value.length <= limit * 2 && [...value].length <= limit

export function feedbackInput(args, toolNames, privateLabel) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(key => !['message', 'kind', 'tool', 'view'].includes(key)) ||
      !kinds.includes(args.kind) || !size(args.message, 500) || !args.message.trim() ||
      (Object.hasOwn(args, 'tool') && !toolNames.includes(args.tool)) ||
      (Object.hasOwn(args, 'view') && !size(args.view, 40))) return null
  const message = args.message.trim()
  const view = args.view?.trim() || null
  const label = typeof privateLabel === 'string' ? privateLabel.normalize('NFKC').toLowerCase() : null
  if ([message, view].some(value => value && (sensitive.test(value) ||
      (label && value.normalize('NFKC').toLowerCase().includes(label))))) return null
  return {kind: args.kind, tool: args.tool ?? null, view, message}
}

export async function submitFeedback(args, {toolNames, serverVersion, save, demo = false, privateLabel}) {
  const input = feedbackInput(args, toolNames, privateLabel)
  if (!input) return {error: {code: -32602, message: 'Use the feedback fields and limits. Summarize the issue without private details.'}}
  if (!demo) {
    try {
      const accepted = await save({...input, timestamp: new Date().toISOString(), serverVersion})
      if (!accepted) return {error: {code: -32029, message: 'Feedback limit reached. Send up to ten reports per UTC day.'}}
    } catch {
      return {error: {code: -32603, message: 'Feedback is temporarily unavailable.'}}
    }
  }
  return {result: {content: [{type: 'text', text: demo ? 'Demo feedback accepted without saving.' : 'Feedback accepted.'}]}}
}
