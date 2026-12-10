import type { PluginFunction } from '@graphql-codegen/plugin-helpers';
import {
  Kind,
  type DirectiveNode,
  type GraphQLEnumType,
  type GraphQLEnumValue,
  type GraphQLSchema,
  type ObjectValueNode,
  type ValueNode,
} from 'graphql';
import { camelCase } from 'case-anything';

import type { SharedPluginConfig } from './shared.js';
import {
  escapeString,
  validateSharedConfig,
  filterSkippedEnumTypes,
  getEnumTypes,
  assertNoCamelCaseCollisions,
  quoteLiteral,
  lcFirst,
} from './shared.js';

export type SmartEnumPluginConfig = SharedPluginConfig & {
  enumClassSuffix?: string;
  emitDescriptionsAsDisplay?: boolean;
  serializeAs?: 'value' | 'wrapped';
  /**
   * Map of GraphQL enum type name → relative import path (relative to the
   * OUTPUT FILE) for hand-authored enums. Each name must exist in the schema.
   * Listing a name here implies it is skipped from generation; it does not
   * also need to appear in `skipEnums` (though it may).
   *
   * When set, the 'enums' output additionally emits a `define<Name>Input`
   * function per entry (schema key list + input pinning) and STOPS emitting
   * `enumRegistry` — the registry must then come from a second `generates`
   * entry with `emit: 'enumRegistry'`. Keeping the registry (the only piece
   * that imports user code) out of this file is what prevents import cycles:
   * user code freely imports generated enums, and hand-authored enums' import
   * closures may include that user code, so this file must never import back.
   */
  externalEnums?: Record<string, string>;
  /**
   * Which output to produce.
   *
   * - 'enums' (default): generated enums; plus, when `externalEnums` is set,
   *   `define<Name>Input` functions that pin each hand-authored enum's input
   *   to the schema's key set. Never imports user code.
   * - 'enumRegistry': the `enumRegistry` barrel only — imports generated
   *   enums from `enumsImportPath` and hand-authored enums from their
   *   `externalEnums` paths. Emit this into its own file that only bootstrap
   *   code imports (a pure sink in the module graph).
   */
  emit?: 'enums' | 'enumRegistry';
  /**
   * Required when `emit: 'enumRegistry'`: import path of the 'enums' output,
   * relative to the registry output file (e.g. './graphqlSmartEnums').
   */
  enumsImportPath?: string;
};

const PLUGIN_PREFIX = '[graphql-codegen-smart-enum]';

const GRAPHQL_NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/;

const validateExternalEnumsConfig = (
  schema: GraphQLSchema,
  config: SmartEnumPluginConfig,
): void => {
  if (config.externalEnums === undefined) {
    return;
  }

  const externalEnums = config.externalEnums;

  if (
    typeof externalEnums !== 'object' ||
    externalEnums === null ||
    Array.isArray(externalEnums)
  ) {
    throw new TypeError(
      `${PLUGIN_PREFIX} Config \`externalEnums\` must be a plain object when provided.`,
    );
  }

  const keys = Object.keys(externalEnums);

  for (const key of keys) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new TypeError(
        `${PLUGIN_PREFIX} Config \`externalEnums\` keys must be non-empty strings.`,
      );
    }

    if (!GRAPHQL_NAME_PATTERN.test(key)) {
      throw new TypeError(
        `${PLUGIN_PREFIX} Config \`externalEnums\` keys must be valid GraphQL type names. Invalid key: '${key}'.`,
      );
    }

    const importPath = externalEnums[key];
    if (typeof importPath !== 'string' || importPath.trim().length === 0) {
      throw new TypeError(
        `${PLUGIN_PREFIX} Config \`externalEnums['${key}']\` must be a non-empty import path string.`,
      );
    }
  }

  const allEnumNames = new Set(
    getEnumTypes(schema).map(enumType => enumType.name),
  );
  const unknown = keys.filter(name => !allEnumNames.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `${PLUGIN_PREFIX} Config \`externalEnums\` contains names that don't correspond to enum types in the schema: ${unknown
        .map(n => `'${n}'`)
        .join(', ')}. Available enum types: ${
        [...allEnumNames]
          .sort()
          .map(n => `'${n}'`)
          .join(', ') || '(none)'
      }.`,
    );
  }
};

const validateConfig = (config: SmartEnumPluginConfig): void => {
  validateSharedConfig(config);

  if (
    config.enumClassSuffix !== undefined &&
    typeof config.enumClassSuffix !== 'string'
  ) {
    throw new TypeError(
      '[graphql-codegen-smart-enum] Config `enumClassSuffix` must be a string when provided.',
    );
  }

  if (
    config.emitDescriptionsAsDisplay !== undefined &&
    typeof config.emitDescriptionsAsDisplay !== 'boolean'
  ) {
    throw new TypeError(
      '[graphql-codegen-smart-enum] Config `emitDescriptionsAsDisplay` must be a boolean when provided.',
    );
  }

  if (
    config.serializeAs !== undefined &&
    config.serializeAs !== 'value' &&
    config.serializeAs !== 'wrapped'
  ) {
    throw new TypeError(
      `[graphql-codegen-smart-enum] config.serializeAs must be 'value' or 'wrapped'`,
    );
  }

  if (
    config.emit !== undefined &&
    config.emit !== 'enums' &&
    config.emit !== 'enumRegistry'
  ) {
    throw new TypeError(
      `[graphql-codegen-smart-enum] config.emit must be 'enums' or 'enumRegistry'`,
    );
  }

  if (
    config.emit === 'enumRegistry' &&
    (typeof config.enumsImportPath !== 'string' ||
      config.enumsImportPath.trim().length === 0)
  ) {
    throw new TypeError(
      `[graphql-codegen-smart-enum] config.enumsImportPath is required (non-empty) when emit is 'enumRegistry' — it is the import path of the 'enums' output relative to the registry file.`,
    );
  }
};

const DEFAULT_ENUM_CLASS_SUFFIX = '';
const ENUM_META_DIRECTIVE_NAME = 'enumMeta';

/** Names that must not appear in `props` (SmartEnum item keys and plugin-emitted fields). */
const RESERVED_CUSTOM_PROP_NAMES = new Set([
  'key',
  'value',
  'display',
  'shortDisplay',
  'description',
  'sortOrder',
  'deprecated',
  'deprecationReason',
  'index',
  '__smart_enum_brand',
  '__smart_enum_type',
]);

/**
 * Literal value allowed for an `@enumMeta` prop. Strings are emitted quoted;
 * booleans and numbers are emitted bare so the `as const` input keeps their
 * literal types (`true`, `2`), not `'true'`.
 */
type EnumMetaPropValue = string | boolean | number;

/** One `{ name, value }` entry of `@enumMeta(props: [...])`. */
type EnumMetaProp = {
  readonly name: string;
  readonly value: EnumMetaPropValue;
};

type ParsedEnumValueMeta = {
  display?: string;
  shortDisplay?: string;
  description?: string;
  sortOrder?: number;
  props?: readonly EnumMetaProp[];
};

const deriveDisplayFromEnumKey = (enumKey: string): string => {
  return enumKey
    .trim()
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll(/[_\-\s]+/g, ' ')
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map(part => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ');
};

const getEnumValueDirective = (
  enumValue: GraphQLEnumValue,
  directiveName: string,
): DirectiveNode | undefined => {
  return enumValue.astNode?.directives?.find(
    directive => directive.name.value === directiveName,
  );
};

const parseStringDirectiveArg = (
  directive: DirectiveNode,
  argName: string,
): string | undefined => {
  const argValue = directive.arguments?.find(
    argument => argument.name.value === argName,
  )?.value;

  return argValue?.kind === Kind.STRING ? argValue.value : undefined;
};

const parseIntDirectiveArg = (
  directive: DirectiveNode,
  argName: string,
): number | undefined => {
  const argValue = directive.arguments?.find(
    argument => argument.name.value === argName,
  )?.value;

  if (argValue?.kind !== Kind.INT) {
    return undefined;
  }

  const parsed = Number.parseInt(argValue.value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
};

const getObjectField = (
  objectNode: ObjectValueNode,
  fieldName: string,
): ValueNode | undefined =>
  objectNode.fields.find(f => f.name.value === fieldName)?.value;

/**
 * Converts a prop's `value` literal. Throws for anything that is not a
 * string, boolean, int or float literal. GraphQL's SDL validation does not
 * type-check directive argument values, so the plugin must.
 */
const parsePropValueLiteral = (
  node: ValueNode,
  location: string,
  propName: string,
): EnumMetaPropValue => {
  switch (node.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN: {
      return node.value;
    }
    case Kind.INT: {
      const parsed = Number(node.value);
      if (!Number.isSafeInteger(parsed)) {
        throw new RangeError(
          `${PLUGIN_PREFIX} enumMeta props value for "${propName}" on ${location} is an Int outside the safe integer range: ${node.value}.`,
        );
      }
      return parsed;
    }
    case Kind.FLOAT: {
      const parsed = Number(node.value);
      if (!Number.isFinite(parsed)) {
        throw new RangeError(
          `${PLUGIN_PREFIX} enumMeta props value for "${propName}" on ${location} is a Float that is not finite: ${node.value}.`,
        );
      }
      return parsed;
    }
    default: {
      throw new Error(
        `${PLUGIN_PREFIX} enumMeta props value for "${propName}" on ${location} must be a string, boolean, int or float literal; got ${node.kind}.`,
      );
    }
  }
};

const parsePropsListFromDirective = (
  directive: DirectiveNode,
  argName: string,
  location: string,
): readonly EnumMetaProp[] | undefined => {
  const argValue = directive.arguments?.find(
    argument => argument.name.value === argName,
  )?.value;

  if (argValue?.kind !== Kind.LIST) {
    return undefined;
  }

  const pairs: EnumMetaProp[] = [];
  for (const [index, element] of argValue.values.entries()) {
    const entryLabel = `enumMeta props entry #${index + 1} on ${location}`;
    if (element.kind !== Kind.OBJECT) {
      throw new Error(
        `${PLUGIN_PREFIX} ${entryLabel} must be an object like { name: "...", value: ... }; got ${element.kind}.`,
      );
    }
    const nameNode = getObjectField(element, 'name');
    if (nameNode?.kind !== Kind.STRING) {
      throw new Error(
        `${PLUGIN_PREFIX} ${entryLabel} must have a string "name" field${
          nameNode === undefined ? '' : `; got ${nameNode.kind}`
        }.`,
      );
    }
    const name = nameNode.value;
    const valueNode = getObjectField(element, 'value');
    if (valueNode === undefined) {
      throw new Error(
        `${PLUGIN_PREFIX} enumMeta props value for "${name}" on ${location} is missing.`,
      );
    }
    pairs.push({
      name,
      value: parsePropValueLiteral(valueNode, location, name),
    });
  }

  return pairs.length > 0 ? pairs : undefined;
};

/** True when @enumMeta only contributes `props` (no display/shortDisplay/description/sortOrder args). */
const isPropsOnlyMeta = (
  parsedMeta?: ParsedEnumValueMeta,
): parsedMeta is ParsedEnumValueMeta & {
  props: readonly EnumMetaProp[];
} => {
  if (
    parsedMeta === undefined ||
    parsedMeta.props === undefined ||
    parsedMeta.props.length === 0
  ) {
    return false;
  }
  return (
    parsedMeta.display === undefined &&
    parsedMeta.shortDisplay === undefined &&
    parsedMeta.description === undefined &&
    parsedMeta.sortOrder === undefined
  );
};

const UNQUOTED_OBJECT_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const formatEmittedCustomPropKey = (name: string): string => {
  if (
    UNQUOTED_OBJECT_KEY_PATTERN.test(name) &&
    !RESERVED_CUSTOM_PROP_NAMES.has(name)
  ) {
    return name;
  }
  return `[${JSON.stringify(name)}]`;
};

const validateCustomProps = (
  props: readonly EnumMetaProp[],
  enumTypeName: string,
  enumValueName: string,
): void => {
  const seen = new Set<string>();
  for (const prop of props) {
    if (seen.has(prop.name)) {
      throw new Error(
        `[graphql-codegen-smart-enum] Duplicate enumMeta props name "${prop.name}" on ${enumTypeName}.${enumValueName}.`,
      );
    }
    seen.add(prop.name);
    if (RESERVED_CUSTOM_PROP_NAMES.has(prop.name)) {
      throw new Error(
        `[graphql-codegen-smart-enum] enumMeta props name "${prop.name}" is reserved on ${enumTypeName}.${enumValueName}.`,
      );
    }
  }
};

const parseEnumMetaDirective = (
  enumTypeName: string,
  enumValue: GraphQLEnumValue,
): ParsedEnumValueMeta | undefined => {
  const enumMetaDirective = getEnumValueDirective(
    enumValue,
    ENUM_META_DIRECTIVE_NAME,
  );
  if (!enumMetaDirective) {
    return undefined;
  }

  const props = parsePropsListFromDirective(
    enumMetaDirective,
    'props',
    `${enumTypeName}.${enumValue.name}`,
  );

  const parsedMeta: ParsedEnumValueMeta = {
    display: parseStringDirectiveArg(enumMetaDirective, 'display'),
    shortDisplay: parseStringDirectiveArg(enumMetaDirective, 'shortDisplay'),
    description: parseStringDirectiveArg(enumMetaDirective, 'description'),
    sortOrder: parseIntDirectiveArg(enumMetaDirective, 'sortOrder'),
    props,
  };

  if (
    parsedMeta.display === undefined &&
    parsedMeta.shortDisplay === undefined &&
    parsedMeta.description === undefined &&
    parsedMeta.sortOrder === undefined &&
    (parsedMeta.props === undefined || parsedMeta.props.length === 0)
  ) {
    return undefined;
  }

  return parsedMeta;
};

const getTrimmedEnumValueDescription = (
  enumValue: GraphQLEnumValue,
): string | undefined => {
  const description = enumValue.description?.trim();
  return typeof description === 'string' && description.length > 0
    ? description
    : undefined;
};

const resolveEnumValueDisplay = (
  enumValue: GraphQLEnumValue,
  parsedMeta?: ParsedEnumValueMeta,
): string => {
  if (typeof parsedMeta?.display === 'string') {
    return parsedMeta.display;
  }

  const valueDescription = getTrimmedEnumValueDescription(enumValue);
  if (typeof valueDescription === 'string') {
    return valueDescription;
  }

  return deriveDisplayFromEnumKey(enumValue.name);
};

const resolveEnumValueDescription = (
  enumValue: GraphQLEnumValue,
  parsedMeta?: ParsedEnumValueMeta,
): string | undefined => {
  if (typeof parsedMeta?.description === 'string') {
    return parsedMeta.description;
  }

  return getTrimmedEnumValueDescription(enumValue);
};

const buildEnumBlock = (
  enumName: string,
  enumType: GraphQLEnumType,
  enumClassSuffix: string,
  emitDescriptionsAsDisplay: boolean,
  serializeAs?: 'value' | 'wrapped',
): { inputLine: string; typeLine: string; enumLine: string } => {
  const generatedName = `${enumName}${enumClassSuffix}`;
  const { inputDefinition, inputName } = buildInput(
    generatedName,
    enumType,
    emitDescriptionsAsDisplay,
  );

  return {
    inputLine: inputDefinition,
    typeLine: `export type ${generatedName} = Enumeration<typeof ${generatedName}>;`,
    enumLine: `export const ${generatedName} = enumeration<typeof ${inputName}>('${escapeString(enumName)}', { input: ${inputName}${
      serializeAs ? `, serializeAs: '${serializeAs}'` : ''
    } });`,
  };
};

const buildExternalImportLines = (
  externalEntries: readonly { importPath: string; identifier: string }[],
): string[] => {
  if (externalEntries.length === 0) {
    return [];
  }

  const byPath = new Map<string, Set<string>>();
  for (const entry of externalEntries) {
    const set = byPath.get(entry.importPath) ?? new Set<string>();
    set.add(entry.identifier);
    byPath.set(entry.importPath, set);
  }

  return [...byPath.entries()]
    .sort(([leftPath], [rightPath]) => leftPath.localeCompare(rightPath))
    .map(([importPath, identifiers]) => {
      const names = [...identifiers].sort((a, b) => a.localeCompare(b));
      return `import { ${names.join(', ')} } from '${escapeString(importPath)}';`;
    });
};

const formatRegistryProperty = (
  graphqlTypeName: string,
  tsIdentifier: string,
): string =>
  graphqlTypeName === tsIdentifier
    ? tsIdentifier
    : `${graphqlTypeName}: ${tsIdentifier}`;

const HEADER_LINES: readonly string[] = [
  '/**',
  ' * -----------------------------------------------------------------------------',
  ' * THIS FILE IS AUTO-GENERATED. DO NOT EDIT MANUALLY.',
  ' * Any manual changes will be overwritten by GraphQL Code Generator.',
  ' * -----------------------------------------------------------------------------',
  ' */',
];

const EXACT_HELPER_LINES: readonly string[] = [
  '/** any key not in the schema resolves to `never`, so unknown keys are rejected */',
  'type Exact<X, K extends string> = X & Record<Exclude<keyof X, K>, never>;',
];

const buildDefineBlock = (
  enumType: GraphQLEnumType,
  serializeAs?: 'value' | 'wrapped',
): string[] => {
  const enumName = enumType.name;
  const enumValues = enumType.getValues();
  assertNoCamelCaseCollisions(
    enumName,
    enumValues.map(enumValue => enumValue.name),
  );

  const keys = enumValues.map(enumValue => camelCase(enumValue.name));
  const keysConstName = `${lcFirst(enumName)}Keys`;
  const keysTypeName = `${enumName}Keys`;
  const factoryName = `define${enumName}Input`;
  const exampleKey = keys[0] ?? 'someKey';

  return [
    `export const ${keysConstName} = [`,
    ...keys.map(key => `  ${quoteLiteral(key)},`),
    '] as const;',
    `export type ${keysTypeName} = (typeof ${keysConstName})[number];`,
    '',
    '/**',
    ` * Pin the ${enumName} input to the schema's value set.`,
    ' *',
    ' * One entry per schema value. A missing key or a key not in the schema is a',
    ' * compile error, so this enum cannot drift from the SDL. Values and display',
    ' * strings are derived from the key; unlike generated enums, schema',
    ' * descriptions are NOT applied as display strings. Pass `display` in an',
    ' * entry to use them, or `value` to override the wire value.',
    ' *',
    ' * Returns the input unchanged (typed): build the enum from it exactly like',
    ' * any other smart enum. The return type is the plain input type so that',
    ' * declaration emit in consuming packages stays cheap.',
    ' *',
    ' * @param input Per-member extras, keyed by schema value.',
    ' * @example',
    ' * ```ts',
    " * import { enumeration, type Enumeration } from '@reharik/smart-enum';",
    ' *',
    ` * const input = ${factoryName}({`,
    ` *   ${exampleKey}: { some: 'extra' },`,
    ' *   // ...one entry per schema value',
    ' * });',
    ' *',
    ` * export type ${enumName} = Enumeration<typeof ${enumName}>;`,
    ` * export const ${enumName} = enumeration<typeof input>('${escapeString(enumName)}', {`,
    ' *   input,',
    ...(serializeAs ? [` *   serializeAs: '${serializeAs}',`] : []),
    ' * });',
    ' * ```',
    ' */',
    `export const ${factoryName} = <`,
    `  const X extends Record<${keysTypeName}, Record<string, unknown>>,`,
    '>(',
    `  input: Exact<X, ${keysTypeName}>,`,
    '): X => input;',
  ];
};

const buildEnumRegistryOutput = (
  schema: GraphQLSchema,
  config: SmartEnumPluginConfig,
): string => {
  const enumClassSuffix = config.enumClassSuffix ?? DEFAULT_ENUM_CLASS_SUFFIX;
  const externalEnumTypeNames = Object.keys(config.externalEnums ?? {}).sort(
    (a, b) => a.localeCompare(b),
  );

  // externalEnums implies skip, same as in the enums output.
  const enumTypes = filterSkippedEnumTypes(getEnumTypes(schema), [
    ...(config.skipEnums ?? []),
    ...externalEnumTypeNames,
  ]);

  const generatedRows = enumTypes.map(enumType => ({
    graphqlTypeName: enumType.name,
    identifier: `${enumType.name}${enumClassSuffix}`,
  }));

  const externalRows = externalEnumTypeNames.map(typeName => ({
    graphqlTypeName: typeName,
    identifier: `${typeName}${enumClassSuffix}`,
    importPath: config.externalEnums![typeName],
  }));

  if (generatedRows.length === 0 && externalRows.length === 0) {
    return '';
  }

  const generatedImportLine =
    generatedRows.length > 0
      ? `import { ${generatedRows
          .map(row => row.identifier)
          .sort((a, b) => a.localeCompare(b))
          .join(', ')} } from '${escapeString(config.enumsImportPath!)}';`
      : '';

  const externalImportLines = buildExternalImportLines(externalRows);

  const combinedRows = [...generatedRows, ...externalRows].sort((a, b) =>
    a.graphqlTypeName.localeCompare(b.graphqlTypeName, undefined, {
      sensitivity: 'base',
    }),
  );

  const registryLine = `export const enumRegistry = { ${combinedRows
    .map(row => formatRegistryProperty(row.graphqlTypeName, row.identifier))
    .join(', ')} } as const;`;

  const lines: string[] = [...HEADER_LINES];
  if (generatedImportLine.length > 0) {
    lines.push('', generatedImportLine);
  }
  if (externalImportLines.length > 0) {
    lines.push('', ...externalImportLines);
  }
  lines.push('', registryLine, '');
  return lines.join('\n');
};

export const plugin: PluginFunction<SmartEnumPluginConfig> = (
  schema,
  _documents,
  config,
): string => {
  validateConfig(config);
  validateExternalEnumsConfig(schema, config);

  if (config.emit === 'enumRegistry') {
    return buildEnumRegistryOutput(schema, config);
  }

  const enumClassSuffix = config.enumClassSuffix ?? DEFAULT_ENUM_CLASS_SUFFIX;
  const emitDescriptionsAsDisplay = config.emitDescriptionsAsDisplay ?? true;

  const externalEnumTypeNames =
    config.externalEnums === undefined
      ? []
      : Object.keys(config.externalEnums).sort((a, b) => a.localeCompare(b));

  // externalEnums implies skip: those enums are hand-written elsewhere.
  const enumTypes = filterSkippedEnumTypes(getEnumTypes(schema), [
    ...(config.skipEnums ?? []),
    ...externalEnumTypeNames,
  ]);

  // With external enums, the registry moves to its own emit ('enumRegistry')
  // and this file emits input definers instead. That keeps this output free of
  // user imports: user code imports generated enums from here, and the
  // hand-authored enums' import closures may include that user code — an
  // import back would form a load-order-dependent cycle that TDZ-crashes at
  // module evaluation.
  const hasExternalEnums = externalEnumTypeNames.length > 0;

  if (enumTypes.length === 0 && !hasExternalEnums) {
    return '';
  }

  const blocks = enumTypes.map(enumType =>
    buildEnumBlock(
      enumType.name,
      enumType,
      enumClassSuffix,
      emitDescriptionsAsDisplay,
      config.serializeAs,
    ),
  );
  const inputLines = blocks.map(block => block.inputLine);
  const typeLines = blocks.map(block => block.typeLine);
  const enumLines = blocks.map(block => block.enumLine);

  // Registry stays inline only when there are no external enums (it then has
  // no user imports and is harmless here).
  const registryLine =
    !hasExternalEnums && enumTypes.length > 0
      ? `export const enumRegistry = { ${enumTypes
          .map(enumType =>
            formatRegistryProperty(
              enumType.name,
              `${enumType.name}${enumClassSuffix}`,
            ),
          )
          .join(', ')} } as const;`
      : '';

  const smartEnumImportLine =
    enumTypes.length > 0
      ? "import { enumeration, type Enumeration } from '@reharik/smart-enum';"
      : '';

  const lines: string[] = [...HEADER_LINES];

  const appendBlock = (chunk: readonly string[]): void => {
    if (chunk.length === 0) {
      return;
    }
    lines.push('', ...chunk);
  };

  if (smartEnumImportLine.length > 0) {
    appendBlock([smartEnumImportLine]);
  }

  appendBlock(inputLines);
  appendBlock(typeLines);
  appendBlock(enumLines);

  if (registryLine.length > 0) {
    appendBlock([registryLine]);
  }

  if (hasExternalEnums) {
    const enumTypeByName = new Map(
      getEnumTypes(schema).map(enumType => [enumType.name, enumType]),
    );
    appendBlock(EXACT_HELPER_LINES);
    for (const enumName of externalEnumTypeNames) {
      appendBlock(
        buildDefineBlock(enumTypeByName.get(enumName)!, config.serializeAs),
      );
    }
  }

  lines.push('');
  return lines.join('\n');
};

const buildInput = (
  generatedName: string,
  enumType: GraphQLEnumType,
  emitDescriptionsAsDisplay: boolean,
): { inputDefinition: string; inputName: string } => {
  const inputName = `${lcFirst(generatedName)}Input`;
  const enumValues = enumType.getValues();
  const originalEnumValues = enumValues.map(enumValue => enumValue.name);
  assertNoCamelCaseCollisions(enumType.name, originalEnumValues);
  const hasDescriptions = enumValues.some(
    enumValue =>
      typeof enumValue.description === 'string' &&
      enumValue.description.trim().length > 0,
  );
  const hasDeprecatedValues = enumValues.some(
    enumValue => typeof enumValue.deprecationReason === 'string',
  );
  const hasEnumMeta = enumValues.some(
    enumValue => parseEnumMetaDirective(enumType.name, enumValue) !== undefined,
  );
  const shouldUseObjectInput =
    hasDeprecatedValues ||
    hasEnumMeta ||
    (emitDescriptionsAsDisplay && hasDescriptions);

  const inputDefinition = shouldUseObjectInput
    ? `const ${inputName} = { ${enumValues
        .map(enumValue => {
          const parsedMeta = parseEnumMetaDirective(enumType.name, enumValue);
          const resolvedDisplay = resolveEnumValueDisplay(
            enumValue,
            parsedMeta,
          );
          const resolvedDescription = resolveEnumValueDescription(
            enumValue,
            parsedMeta,
          );
          const objectFields: string[] = [];
          const entryKey = camelCase(enumValue.name);
          const hasParsedMeta = parsedMeta !== undefined;
          const propsOnly = isPropsOnlyMeta(parsedMeta);

          if (!propsOnly && (emitDescriptionsAsDisplay || hasParsedMeta)) {
            objectFields.push(`display: '${escapeString(resolvedDisplay)}'`);
          }

          if (typeof parsedMeta?.shortDisplay === 'string') {
            objectFields.push(
              `shortDisplay: '${escapeString(parsedMeta.shortDisplay)}'`,
            );
          }

          if (hasParsedMeta && typeof resolvedDescription === 'string') {
            objectFields.push(
              `description: '${escapeString(resolvedDescription)}'`,
            );
          }

          if (typeof parsedMeta?.sortOrder === 'number') {
            objectFields.push(`sortOrder: ${parsedMeta.sortOrder}`);
          }

          if (parsedMeta?.props !== undefined && parsedMeta.props.length > 0) {
            validateCustomProps(
              parsedMeta.props,
              enumType.name,
              enumValue.name,
            );
            for (const prop of parsedMeta.props) {
              objectFields.push(
                `${formatEmittedCustomPropKey(prop.name)}: ${quoteLiteral(prop.value)}`,
              );
            }
          }

          if (typeof enumValue.deprecationReason === 'string') {
            objectFields.push(
              'deprecated: true',
              `deprecationReason: '${escapeString(enumValue.deprecationReason)}'`,
            );
          }

          return `${quoteLiteral(entryKey)}: { ${objectFields.join(', ')} }`;
        })
        .join(', ')} } as const;`
    : `const ${inputName} = [${enumValues
        .map(enumValue => quoteLiteral(camelCase(enumValue.name)))
        .join(', ')}] as const;`;
  return { inputDefinition, inputName };
};
