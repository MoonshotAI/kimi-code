import { nameProblem, type AcceptanceInput } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const FUNCTION_NAME = /^[a-zA-Z0-9_:.-]{1,128}$/;

export function googleRequestProblems(input: AcceptanceInput): string[] {
  return [...declarationProblems(input), ...signatureProblems(input)];
}

function signatureProblems(input: AcceptanceInput): string[] {
  const contents = asArray(asRecord(input.body)['contents']).map(asRecord);
  const turnStart = contents.findLastIndex((content) => content['role'] !== 'model' && asArray(content['parts']).some((part) => asRecord(part)['functionResponse'] === undefined));
  return contents.flatMap((content, index) => {
    if (index < turnStart || content['role'] !== 'model') return [];
    const parts = asArray(content['parts']).map(asRecord);
    const partIndex = parts.findIndex((part) => part['functionCall'] !== undefined);
    if (partIndex === -1) return [];
    const part = parts[partIndex]!;
    const id = asRecord(part['functionCall'])['id'];
    const signature = input.sent.call(id, input.model)?.extras?.['thought_signature_b64'];
    if (typeof signature !== 'string' || part['thoughtSignature'] === signature) return [];
    return [`contents[${index}].parts[${partIndex}] replays function call ${JSON.stringify(id)} of the current turn without the thoughtSignature the model returned with it, which Gemini rejects`];
  });
}

function declarationProblems(input: AcceptanceInput): string[] {
  return asArray(asRecord(input.body)['tools']).flatMap((rawTool, toolIndex) =>
    asArray(asRecord(rawTool)['functionDeclarations']).flatMap((raw, index) => {
      const declaration = asRecord(raw);
      const where = `tools[${toolIndex}].functionDeclarations[${index}]`;
      return [
        nameProblem(where, declaration['name'], FUNCTION_NAME, 'Gemini'),
        isSet(declaration['parameters']) && isSet(declaration['parametersJsonSchema'])
          ? `${where} ${JSON.stringify(declaration['name'])} sets both parameters and parametersJsonSchema, which Gemini rejects: they are mutually exclusive`
          : undefined,
      ].filter((problem) => problem !== undefined);
    }),
  );
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}
