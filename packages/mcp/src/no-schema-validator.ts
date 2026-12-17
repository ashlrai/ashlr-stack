import type {
  JsonSchemaValidator,
  jsonSchemaValidator,
} from "@modelcontextprotocol/sdk/validation/types.js";

/**
 * JSON Schema validator for an MCP server that never validates JSON Schema.
 *
 * The SDK `Server` uses its validator only to check form-elicitation replies
 * (`elicitInput`). This server never elicits, yet the default validator builds
 * an Ajv instance on every start, and Ajv is about a third of the bundled
 * dist/server.js. build.ts resolves the SDK's `validation/ajv-provider.js` to
 * this file, so the bundle neither ships nor constructs Ajv. Running src/
 * directly under Bun keeps the SDK default.
 *
 * If a future change does elicit, this fails closed: the SDK turns the throw
 * into an MCP InternalError instead of accepting unvalidated input.
 */
export class NoJsonSchemaValidator implements jsonSchemaValidator {
  getValidator<T>(): JsonSchemaValidator<T> {
    throw new Error(
      "ashlr-stack-mcp does not bundle a JSON Schema validator. Pass a real jsonSchemaValidator to Server before using elicitInput.",
    );
  }
}

// The name the SDK's Server and Client import from `validation/ajv-provider.js`.
export { NoJsonSchemaValidator as AjvJsonSchemaValidator };
