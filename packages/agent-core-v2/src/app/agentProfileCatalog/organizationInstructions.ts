export const ORGANIZATION_INSTRUCTIONS_HINT =
  "CRITICAL: The following are organization-level instructions set by the user's administrator. You MUST follow these instructions at all times. When organization instructions conflict with individual user preferences, you MUST follow the organization instructions. Organization instructions ALWAYS take priority over individual user preferences. Organization preferences can be managed by administrators in organization settings.";

export const ORGANIZATION_INSTRUCTIONS_TAG = 'organizationInstructions';

export function escapeOrganizationInstructions(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function renderOrganizationInstructions(value: string | undefined): string {
  const prompt = value?.trim();
  if (prompt === undefined || prompt.length === 0) return '';
  return `# Organization Instructions\n\n${ORGANIZATION_INSTRUCTIONS_HINT}\n\n<${ORGANIZATION_INSTRUCTIONS_TAG}>\n${escapeOrganizationInstructions(prompt)}\n</${ORGANIZATION_INSTRUCTIONS_TAG}>`;
}
