import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";

import { router } from "@acme/api";
import { UserRole } from "@acme/shared/app/enums";
import {
  Permission,
  ROLE_ORG_TYPES,
  roleHasPermission,
} from "@acme/shared/app/permissions";
import { Client, Header } from "@acme/shared/common/enums";

import { getBaseUrl } from "~/lib/get-base-url";
import packageJson from "../package.json";

// OpenAPI types for spec manipulation
interface OpenAPIParameter {
  name: string;
  in: string;
  required?: boolean;
  allowEmptyValue?: boolean;
  schema: { type: string; default?: string };
  description?: string;
}

interface OpenAPIOperation {
  parameters?: OpenAPIParameter[];
  [key: string]: unknown;
}

interface OpenAPIPathItem {
  get?: OpenAPIOperation;
  post?: OpenAPIOperation;
  put?: OpenAPIOperation;
  patch?: OpenAPIOperation;
  delete?: OpenAPIOperation;
  options?: OpenAPIOperation;
  head?: OpenAPIOperation;
  [key: string]: unknown;
}

interface OpenAPISpec {
  paths?: Record<string, OpenAPIPathItem>;
  components?: {
    parameters?: Record<string, OpenAPIParameter>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * The docs' role and permission table, built from `Permission`,
 * `ROLE_PERMISSIONS` and `ROLE_ORG_TYPES`, so it always matches the role map.
 */
const rolesAndPermissionsMarkdown = (): string => {
  const header = `| Permission | What it allows | ${UserRole.join(" | ")} |`;
  const divider = `| --- | --- | ${UserRole.map(() => ":---:").join(" | ")} |`;
  const rows = Object.values(Permission).map(
    (permission) =>
      `| ${permission.displayName} (\`${permission.name}\`) | ${permission.description} | ${UserRole.map(
        (role) => (roleHasPermission(role, permission) ? "✅" : "—"),
      ).join(" | ")} |`,
  );
  return [
    "People and API keys are given roles on orgs. A role on an org also applies to every org below it. Each role includes the permissions below:",
    "",
    header,
    divider,
    ...rows,
    "",
    "A permission is checked only by endpoints that list it in a **Required permission(s)** line in their description.",
    "",
    `Some roles can be given only on certain org types: ${Object.entries(
      ROLE_ORG_TYPES,
    )
      .map(([role, orgTypes]) => `\`${role}\` (${orgTypes.join(", ")})`)
      .join(", ")}.`,
  ].join("\n");
};

export async function openApiJson(request: Request): Promise<Response> {
  const baseUrl = getBaseUrl(request);

  const generator = new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  });

  const spec = (await generator.generate(router, {
    filter: () => true,
    info: {
      title: "F3 Nation API",
      version: packageJson.version,
      description: `# Authentication

Most endpoints require a Bearer token passed in the Authorization header. Public endpoints, including the reads described under **Public Reads Need No Key**, need no token.

## Required Headers

Requests include the following headers:

### 1. Authorization Header (Required except for public endpoints)
\`\`\`
Authorization: Bearer YOUR_API_KEY
\`\`\`

The Bearer token is an API key that represents programmatic access to the F3 Nation API. This key must be a valid, non-revoked API key that has not expired.

### 2. Client Header (Required)
\`\`\`
Client: your-app-identifier
\`\`\`

The \`Client\` header must be present and contain a string that identifies your application or service. This helps us track API usage and troubleshoot issues. Examples: \`https://f3milwaukee.com/locations\`, \`gloom-scheduler\`, \`Tackles Postman\`, etc.

## Getting Started

### Step 1: Generate an API Key
Navigate to **https://admin.f3nation.com/api-keys** if you are an admin on a specific region or the F3 Nation organization. You can:
- Create new API keys
- Set expiration dates for security
- View and revoke keys

### Step 2: Configure Your Client
Use the generated API key and a descriptive client identifier in your application:

\`\`\`bash
curl -X GET "https://api.f3nation.com/v1/position" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Client: my-app"
\`\`\`

### Step 3: Make API Calls
Include both headers in every request that needs a key, and the \`Client\` header in every request.

## Public Reads Need No Key

Read endpoints that serve public data, such as the map and the org chart, work without an API key; an endpoint that needs a key answers 401 without one. Call public reads with just the \`Client\` header. Without a key they leave out inactive and private records and withhold contact details that are not meant for the public; the org chart shows organization contact details, because they are its public contact.

## Role-Based Access

${rolesAndPermissionsMarkdown()}

A regional admin can create keys with roles on the organizations they administer. Creating a key requires at least one role; a key with no editor or admin role grants nothing beyond a request without a key, except what a role only API keys can hold allows.

## Best Practices

1. **Keep Keys Secure**: Never commit API keys to version control or ship them in front-end code. Use environment variables instead. A site that only needs public data should send no key.
2. **Use Expiration Dates**: Set expiration dates on keys to limit exposure window in case of compromise.

## Error Handling

- **401 Unauthorized**: Missing, invalid, revoked, or expired API key
- **403 Forbidden**: Valid API key but insufficient permissions for the requested resource
- **429 Too Many Requests**: Rate limit exceeded (500 requests per 60 seconds)`,
      contact: {
        name: "F3 Nation",
        url: "https://f3nation.com",
      },
    },
    servers: [{ url: `${baseUrl}` }],
    security: [{ bearerAuth: [] }],
    // @ts-expect-error -- https://github.com/scalar/scalar/pull/1305
    "x-tagGroups": [
      {
        name: "api",
        tags: [
          "api-key",
          "event",
          "event-instance",
          "event-type",
          "event-tag",
          "attendance",
          "feedback",
          "location",
          "org",
          "ping",
          "position",
          "request",
          "user",
        ],
      },
      {
        name: "map",
        tags: ["map.event", "map.location", "revalidate"],
      },
      {
        name: "Org Chart",
        tags: ["Org Chart"],
      },
      {
        name: "Last Reviewed",
        tags: ["Last Reviewed"],
      },
      {
        name: "Me",
        tags: ["Me"],
      },
      {
        name: "Slack",
        tags: ["slack"],
      },
      {
        name: "Status",
        tags: ["status"],
      },
    ],
    tags: [
      {
        name: "api-key",
        description: "API key management for programmatic access",
      },
      { name: "event", description: "Workout event management" },
      {
        name: "event-instance",
        description: "Specific occurrences of workout events",
      },
      { name: "event-type", description: "Event type/category management" },
      {
        name: "event-tag",
        description: "Event tag management for categorization",
      },
      {
        name: "feedback",
        description: "Problems, ideas and questions sent to F3 tech support",
      },
      { name: "attendance", description: "Attendance management for events" },
      {
        name: "location",
        description: "Physical location management for workouts",
      },
      {
        name: "Me",
        description:
          "Used by the F3 Me app to allow authenticated users to manage their profile",
      },
      {
        name: "org",
        description: "Organization management (regions, AOs, etc.)",
      },
      {
        name: "Org Chart",
        description: "Organization chart data and leadership",
      },
      {
        name: "Last Reviewed",
        description: "Orgs, locations and events due for annual review",
      },
      { name: "ping", description: "Health check endpoints" },
      {
        name: "position",
        description: "Position and role management for organizations",
      },
      { name: "request", description: "Data change request workflow" },
      { name: "user", description: "User account management" },
      {
        name: "map.event",
        description: "Map event/workout endpoints for filtering and querying",
      },
      { name: "revalidate", description: "Cache revalidation for map data" },
      {
        name: "slack",
        description:
          "Slack and F3 Nation Slack app integration endpoints for managing content",
      },
      {
        name: "status",
        description: "Service status and health check endpoints",
      },
    ],

    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
      parameters: {
        ClientHeader: {
          name: Header.Client,
          in: "header",
          required: false,
          schema: { type: "string", default: Client.SCALAR_API },
          description:
            "Client identifier for API requests. Required for all endpoints.",
        },
      },
    },
  })) as OpenAPISpec;

  // oRPC marks query parameters as allowing blanks, but this flag rejects them.
  const userById = spec.paths?.["/v1/user/id/{id}"]?.get;
  const includeSlackIds = userById?.parameters?.find(
    (parameter) =>
      parameter.in === "query" && parameter.name === "includeSlackIds",
  );
  if (includeSlackIds) includeSlackIds.allowEmptyValue = false;

  for (const path of [
    "/v1/last-reviewed/progress",
    "/v1/last-reviewed/activity",
  ]) {
    for (const parameter of spec.paths?.[path]?.get?.parameters ?? []) {
      if (
        parameter.in === "query" &&
        ["orgId", "includeDescendants"].includes(parameter.name)
      )
        parameter.allowEmptyValue = false;
    }
  }

  // Add Client header parameter to components
  const clientHeaderParam: OpenAPIParameter = {
    name: Header.Client,
    in: "header",
    required: true,
    schema: {
      type: "string",
      default: Client.SCALAR_API,
    },
    description:
      "Client identifier for API requests. A string that identifies your application or service (e.g., 'https://f3milewaukee.com/location', 'gloom-scheduler', 'Tackles Postaman'). Required for all endpoints.",
  };

  // Ensure components.parameters exists
  spec.components ??= {};
  spec.components.parameters ??= {};
  spec.components.parameters.ClientHeader = clientHeaderParam;

  // Each operation's `security` comes from its procedure tier
  // (packages/api/src/shared.ts): public and public-read tiers set their own,
  // everything else inherits the document-level bearer requirement above.
  // The Client header is documented on every operation except /v1/status,
  // which status monitors call without one.
  const CLIENT_HEADER_EXEMPT_PATHS = new Set(["/v1/status"]);
  const httpMethods = [
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "options",
    "head",
  ] as const;

  if (spec.paths) {
    for (const [path, pathItem] of Object.entries(spec.paths)) {
      for (const method of httpMethods) {
        const operation = pathItem[method];
        if (operation && !CLIENT_HEADER_EXEMPT_PATHS.has(path)) {
          operation.parameters ??= [];
          // Add reference to the Client header parameter
          operation.parameters.unshift({
            $ref: "#/components/parameters/ClientHeader",
          } as unknown as OpenAPIParameter);
        }
      }
    }
  }

  return new Response(JSON.stringify(spec), {
    headers: { "Content-Type": "application/json" },
  });
}
