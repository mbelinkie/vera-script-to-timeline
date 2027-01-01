import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import standalone from "ajv/dist/standalone/index.js";
import scriptDocumentSchema from "../../../contracts/script-document-v2.schema.json" with { type: "json" };
import projectSettingsSchema from "../../../contracts/authoring-project-settings-v1.schema.json" with { type: "json" };
import projectSettingsV2Schema from "../../../contracts/authoring-project-settings-v2.schema.json" with { type: "json" };
import type { ArticlePresentationV2, AuthoringProjectSettingsV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";

const ajv = new Ajv2020({ allErrors: true, strict: true, code: { source: true } });
formatsModule.default.default(ajv);
ajv.addSchema(projectSettingsSchema);
ajv.addSchema(projectSettingsV2Schema);
export const validateProjectSettingsV2 = ajv.compile<AuthoringProjectSettingsV2>(projectSettingsV2Schema);
export const validateStructure = ajv.compile<ScriptDocumentV2>(scriptDocumentSchema);
export const validateArticlePresentationStructure = ajv.compile<ArticlePresentationV2>({
  $ref: scriptDocumentSchema.$id + "#/$defs/ArticlePresentationV2",
});

/** Compile the same schema for an authoring page whose CSP forbids eval. */
export function browserStructureValidator(): string {
  return `const module = { exports: {} }; const exports = module.exports;\n${standalone.default(ajv, validateStructure)}\nexport const validateStructure = module.exports;`;
}
