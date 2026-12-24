import { misuse, nameProblem, preview, rejection, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const FUNCTION_NAME = /^[a-zA-Z0-9_:.-]{1,128}$/;
const MULTIMODAL_RESPONSES = /^gemini-(?:[3-9]|[1-9]\d)/;
const FILE_URI = /^(?:https?|gs):\/\//i;
const RESPONSE_IMAGES: ReadonlySet<unknown> = new Set(['image/png', 'image/jpeg', 'image/webp']);
const SIGNATURES_REQUIRED = /^gemini-(?![12][.-])/;
const PLACEHOLDER_SIGNATURES: ReadonlySet<unknown> = new Set(['skip_thought_signature_validator', 'context_engineering_is_the_way_to_go']);
const BUDGET_ONLY = /^gemini-2\.5/;
const NO_MODEL_ENDING = /^gemini-(?:3\.[6-9]|3\.5-flash-lite|[4-9]|[1-9]\d)/;
const TRAILING_TOOL_TEXT_MODELS = /^gemini-4-neon(?:-|$)/;

type Json = Record<string, unknown>;

export function googleRejections(input: AcceptanceInput): Rejection[] {
  return [...turnProblems(input), ...thinkingProblems(input), ...declarationProblems(input), ...signatureProblems(input), ...toolMediaProblems(input), ...fileProblems(input)];
}

function contentsOf(input: AcceptanceInput): { readonly role: unknown; readonly parts: readonly Json[] }[] {
  return asArray(asRecord(input.body)['contents']).map(asRecord).map((content) => ({ role: content['role'], parts: asArray(content['parts']).map(asRecord) }));
}

function turnProblems(input: AcceptanceInput): Rejection[] {
  const contents = contentsOf(input);
  const problems = contents.flatMap(({ role, parts }, index) => {
    const at = `contents[${index}] (${String(role)})`;
    if (parts.length === 0) return [rejection(`${at} has no parts, which Gemini rejects`, `* GenerateContentRequest.contents[${index}].parts: contents.parts must not be empty.`)];
    const previous = contents[index - 1];
    const calls = parts.flatMap((part) => (isSet(part['functionCall']) ? [asRecord(part['functionCall'])] : []));
    if (role === 'model') return calls.length === 0 ? [] : callTurnProblems(at, calls, previous?.role === 'model', input);
    const asked = contents.slice(0, index).findLast((content) => content.role === 'model')?.parts.map((part) => asRecord(part['functionCall'])) ?? [];
    if (parts.some((part) => isSet(part['functionResponse'])) && !followsCalls(contents, index)) {
      return [rejection(`${at} answers function calls without following the turn that makes them, which Gemini rejects`, 'Please ensure that function response turn comes immediately after a function call turn.')];
    }
    return parts.flatMap((part) => nameProblems(at, asked, asRecord(part['functionResponse'])));
  });
  const last = contents.at(-1);
  if (last?.role === 'user' && TRAILING_TOOL_TEXT_MODELS.test(input.model ?? '')) {
    const lastResponse = last.parts.findLastIndex((part) => isSet(part['functionResponse']));
    if (lastResponse !== -1 && last.parts.slice(lastResponse + 1).some((part) => isSet(part['text']))) {
      problems.push(rejection(`contents[${contents.length - 1}] (user) ends with text after its function responses, which Gemini rejects`, 'Requests ending with a model turn are not supported.'));
    }
  }
  if (last?.role !== 'model' || last.parts.length === 0 || !NO_MODEL_ENDING.test(input.model ?? '')) return problems;
  return [...problems, rejection(`the request ends with a model turn, which ${String(input.model)} rejects`, 'Requests ending with a model turn are not supported.')];
}

function followsCalls(contents: ReturnType<typeof contentsOf>, index: number): boolean {
  const asking = contents.slice(0, index).findLast(({ role, parts }) => role === 'model' || parts.every((part) => !isSet(part['functionResponse'])));
  return asking?.role === 'model' && asking.parts.some((part) => isSet(part['functionCall']));
}

function callTurnProblems(at: string, calls: readonly Json[], afterModel: boolean, input: AcceptanceInput): Rejection[] {
  if (afterModel) {
    return [rejection(`${at} calls functions without following a user turn or a function response, which Gemini rejects`, 'Please ensure that function call turn comes immediately after a user turn or after a function response turn.')];
  }
  const ids = calls.map((functionCall) => functionCall['id']);
  const split = ids.find((id) => input.sent.callsReturnedWith(id, input.model).some((sibling) => !ids.includes(sibling)));
  if (split === undefined) return [];
  return [rejection(`${at} replays function call ${JSON.stringify(split)} without the parallel calls the model returned with it, which Gemini rejects: parallel calls stay together in one turn`, 'Please ensure that the number of function response parts is equal to the number of function call parts of the function call turn.')];
}

function nameProblems(at: string, calls: readonly Json[], response: Json): Rejection[] {
  const answered = calls.find((functionCall) => isSet(response['id']) && functionCall['id'] === response['id']);
  if (answered === undefined || calls.some((functionCall) => functionCall['id'] === response['id'] && functionCall['name'] === response['name'])) return [];
  return [misuse(`${at} answers function call ${JSON.stringify(response['id'])} to ${JSON.stringify(answered['name'])} under the name ${JSON.stringify(response['name'])}`)];
}

function thinkingProblems(input: AcceptanceInput): Rejection[] {
  const config = asRecord(asRecord(asRecord(input.body)['generationConfig'])['thinkingConfig']);
  if (!isSet(config['thinkingLevel'])) return [];
  if (isSet(config['thinkingBudget'])) return [rejection('the request sets both thinkingLevel and thinkingBudget, which Gemini rejects', 'You can only set only one of thinking budget and thinking level.')];
  if (!BUDGET_ONLY.test(input.model ?? '')) return [];
  return [rejection(`the request sets thinkingLevel, which ${String(input.model)} rejects: this family only takes thinkingBudget`, 'Thinking level is not supported for this model.')];
}

function signatureProblems(input: AcceptanceInput): Rejection[] {
  if (!SIGNATURES_REQUIRED.test(input.model ?? '')) return [];
  const contents = contentsOf(input);
  const turnStart = contents.findLastIndex(({ role, parts }) => role !== 'model' && parts.some((part) => !isSet(part['functionResponse']) && !isToolMedia(parts, part)));
  return contents.flatMap(({ role, parts }, index) => {
    if (index < turnStart || role !== 'model') return [];
    const partIndex = parts.findIndex((part) => isSet(part['functionCall']));
    const part = parts[partIndex];
    if (part === undefined) return [];
    const { id, name } = asRecord(part['functionCall']);
    const returned = input.sent.call(id, input.model);
    const signature = returned?.extras?.['thought_signature_b64'];
    const replayed = part['thoughtSignature'];
    if ((returned !== undefined && signature === undefined) || PLACEHOLDER_SIGNATURES.has(replayed)) return [];
    if (typeof replayed === 'string' && replayed !== '' && (returned === undefined || replayed === signature)) return [];
    const missing = replayed === undefined || replayed === '';
    return [
      rejection(
        `contents[${index}].parts[${partIndex}] replays function call ${JSON.stringify(id)} of the current turn ${missing ? 'without a thoughtSignature' : 'with another thoughtSignature than the model returned'}, which Gemini 3 and later reject`,
        missing ? `Function call \`${String(name)}\` in the \`${index}.\` content block is missing a \`thought_signature\`.` : 'Corrupted thought signature.',
      ),
    ];
  });
}

function isToolMedia(parts: readonly Json[], part: Json): boolean {
  return isSet(part['inlineData']) && parts.some((sibling) => isSet(sibling['functionResponse']));
}

function toolMediaProblems(input: AcceptanceInput): Rejection[] {
  if (!MULTIMODAL_RESPONSES.test(input.model ?? '')) return [];
  return contentsOf(input).flatMap(({ parts }, index) => {
    if (parts.every((part) => !isSet(part['functionResponse']))) return [];
    const beside = parts.findIndex((part) => RESPONSE_IMAGES.has(mediaTypeOf(part)));
    const unsupported = parts.flatMap((part, partIndex) =>
      asArray(asRecord(part['functionResponse'])['parts']).map(asRecord).map(mediaTypeOf).filter((type) => type.startsWith('image/') && !RESPONSE_IMAGES.has(type)).map((type) =>
        rejection(`contents[${index}].parts[${partIndex}] nests an image of the type ${type} in its function response, which Gemini rejects: it accepts PNG, JPEG and WebP there`, `Unsupported MIME type in function_response.parts: ${type}. Supported types: image/png, image/jpeg, image/webp`),
      ),
    );
    if (beside === -1) return unsupported;
    return [
      ...unsupported,
      rejection(
        `contents[${index}].parts[${beside}] puts an image beside the function response it belongs to, which Gemini 3 rejects: it goes into functionResponse.parts`,
        'Requests ending with a model turn are not supported.',
      ),
    ];
  });
}

function mediaTypeOf(part: Json): string {
  const type = asRecord(part['inlineData'])['mimeType'];
  return typeof type === 'string' ? type.toLowerCase() : '';
}

function fileProblems(input: AcceptanceInput): Rejection[] {
  return asArray(asRecord(input.body)['contents']).map(asRecord).flatMap((content, index) =>
    asArray(content['parts']).map(asRecord).flatMap((part, partIndex) =>
      [part, ...asArray(asRecord(part['functionResponse'])['parts']).map(asRecord)].flatMap((holder) => {
        const uri = asRecord(holder['fileData'])['fileUri'];
        if (typeof uri !== 'string' || FILE_URI.test(uri)) return [];
        return [rejection(`contents[${index}].parts[${partIndex}] has the file URI ${preview(uri)}, which Gemini rejects: it is neither a web URL nor a gs:// URI`, `Invalid or unsupported file uri: ${uri}`)];
      }),
    ),
  );
}

function declarationProblems(input: AcceptanceInput): Rejection[] {
  return asArray(asRecord(input.body)['tools']).flatMap((rawTool, toolIndex) =>
    asArray(asRecord(rawTool)['functionDeclarations']).flatMap((raw, index) => {
      const declaration = asRecord(raw);
      const where = `tools[${toolIndex}].functionDeclarations[${index}]`;
      return [
        nameProblem(where, declaration['name'], FUNCTION_NAME, 'Gemini'),
        isSet(declaration['parameters']) && isSet(declaration['parametersJsonSchema'])
          ? rejection(`${where} ${JSON.stringify(declaration['name'])} sets both parameters and parametersJsonSchema, which Gemini rejects: they are mutually exclusive`)
          : undefined,
      ].filter((problem) => problem !== undefined);
    }),
  );
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}
