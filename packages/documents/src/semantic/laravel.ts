import type { CcmEdge, CcmNode } from "@sage/contracts";
import { compactEvidence, ensureFeatureNode, evidenceSpan, emptyFragment, humanLabel, semanticEdgeId, semanticId } from "./builder.ts";
import type { DataOperation, SemanticEdge, SemanticFragment, SemanticInput, SemanticNode } from "./model.ts";

type Token = { value: string; start: number; end: number; kind: "identifier" | "string" | "number" | "symbol" };
type GroupScope = { prefix: string; middleware: string[]; prefixUnknown: boolean; middlewareUnknown: boolean };
type RouteInfo = { filePath: string; methods: string[]; path: string; controller: string; controllerRef: string; action: string; start: number; end: number; scope: GroupScope };
type HandlerInfo = { start: number; end: number; nameStart: number; nameEnd: number; bodyStart: number; bodyEnd: number };
type PhpMethod = HandlerInfo & { name: string; visibility: "public" | "protected" | "private" | null; parameters: Token[][] };
type PhpClass = { name: string; namespace: string; start: number; end: number; bodyStart: number; bodyEnd: number; methods: Map<string, PhpMethod[]> };
type ServiceClass = { filePath: string; bytes: Uint8Array; source: string; classInfo: PhpClass };
type PhpClassSource = { filePath: string; bytes: Uint8Array; source: string; classInfo: PhpClass };
type MiddlewareAlias = { classRef: string | null; filePath: string; start: number; end: number };
type ServiceCall = { start: number; end: number; target: ServiceClass; method: PhpMethod; bindingEvidence: Array<{ start: number; end: number }> };
type ModelInfo = { path: string; name: string; namespace: string; fullName: string; start: number; end: number; eloquent: boolean; overriddenMethods: Set<string> };
type TokenRange = { start: number; end: number };
const AUTH_MIDDLEWARE = /^(?:auth(?::|$)|auth\.basic)/;

function eloquentCrudOperations(operation: string): DataOperation[] {
  const method = operation.toLowerCase();
  if (["create", "insert"].includes(method)) return ["create"];
  if (method === "firstorcreate") return ["read", "create"];
  if (method === "updateorcreate") return ["read", "upsert"];
  if (method === "upsert") return ["upsert"];
  if (method === "save") return ["persist"];
  if (method === "update") return ["update"];
  if (["delete", "destroy"].includes(method)) return ["delete"];
  if (["first", "find", "findorfail", "firstorfail", "get", "all", "count", "exists", "pluck", "value", "sum", "paginate"].includes(method)) return ["read"];
  return [];
}

function eloquentCrudLabel(operation: DataOperation): string {
  if (operation === "upsert") return "creates or updates";
  if (operation === "persist") return "persists a model";
  return `${operation}s`;
}

/** Small PHP lexer. It drops comments and treats quoted strings as indivisible tokens. */
function lex(source: string): Token[] {
  const result: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const start = i, c = source[i]!;
    if (/\s/u.test(c)) { i += 1; continue; }
    if (c === "#" || (c === "/" && source[i + 1] === "/")) { while (i < source.length && source[i] !== "\n") i += 1; continue; }
    if (c === "/" && source[i + 1] === "*") { i += 2; while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1; i = Math.min(source.length, i + 2); continue; }
    if (c === "'" || c === '"') {
      const quote = c; i += 1; let value = "";
      while (i < source.length) {
        const ch = source[i]!;
        if (ch === "\\" && i + 1 < source.length) { value += source[i + 1]!; i += 2; continue; }
        if (ch === quote) { i += 1; break; }
        value += ch; i += 1;
      }
      result.push({ value, start, end: i, kind: "string" }); continue;
    }
    if (/[A-Za-z_$\\\u0080-\uffff]/u.test(c)) {
      i += 1; while (i < source.length && /[\w$\\\u0080-\uffff]/u.test(source[i]!)) i += 1;
      result.push({ value: source.slice(start, i), start, end: i, kind: "identifier" }); continue;
    }
    if (/[0-9]/u.test(c)) { i += 1; while (i < source.length && /[\w.]/u.test(source[i]!)) i += 1; result.push({ value: source.slice(start, i), start, end: i, kind: "number" }); continue; }
    const op = ["?->", "::", "->", "=>", "...", "??", "===", "!==", "==", "!=", "<=", ">=", "&&", "||"]
      .find(value => source.startsWith(value, i));
    if (op) { i += op.length; result.push({ value: op, start, end: i, kind: "symbol" }); continue; }
    i += 1; result.push({ value: c, start, end: i, kind: "symbol" });
  }
  return result;
}

function matching(tokens: Token[], start: number, open = "(", close = ")"): number {
  if (tokens[start]?.value !== open) return -1;
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    if (tokens[i]!.value === open) depth += 1;
    else if (tokens[i]!.value === close && --depth === 0) return i;
  }
  return -1;
}
/** Nested callables are definitions/callback bodies, not automatically part of the enclosing request path. */
function deferredCallableRanges(tokens: Token[], start: number, end: number): TokenRange[] {
  const ranges: TokenRange[] = [];
  for (let i = start; i < end; i += 1) {
    if (tokens[i]!.value === "function") {
      let params = i + 1;
      while (params < end && tokens[params]!.value !== "(" && ![";", "{", "=>"].includes(tokens[params]!.value)) params += 1;
      const paramsEnd = matching(tokens, params);
      if (paramsEnd < 0) continue;
      let body = paramsEnd + 1;
      while (body < end && !["{", ";", "=>"].includes(tokens[body]!.value)) body += 1;
      if (tokens[body]?.value !== "{") continue;
      const bodyEnd = matching(tokens, body, "{", "}");
      if (bodyEnd > body) { ranges.push({ start: i, end: bodyEnd }); i = bodyEnd; }
      continue;
    }
    if (tokens[i]!.value !== "fn") continue;
    let params = i + 1;
    while (params < end && tokens[params]!.value !== "(" && ![";", "{"].includes(tokens[params]!.value)) params += 1;
    const paramsEnd = matching(tokens, params);
    if (paramsEnd < 0) continue;
    let arrow = paramsEnd + 1;
    while (arrow < end && tokens[arrow]!.value !== "=>" && ![";", "{"].includes(tokens[arrow]!.value)) arrow += 1;
    if (tokens[arrow]?.value !== "=>") continue;
    let round = 0, square = 0, curly = 0, expressionEnd = end;
    for (let cursor = arrow + 1; cursor < end; cursor += 1) {
      const value = tokens[cursor]!.value;
      if (round === 0 && square === 0 && curly === 0 && [",", ";", ")", "]", "}"].includes(value)) { expressionEnd = cursor - 1; break; }
      if (value === "(") round += 1; else if (value === ")") round -= 1;
      else if (value === "[") square += 1; else if (value === "]") square -= 1;
      else if (value === "{") curly += 1; else if (value === "}") curly -= 1;
    }
    if (expressionEnd >= arrow + 1) { ranges.push({ start: i, end: expressionEnd }); i = expressionEnd; }
  }
  return ranges.sort((a, b) => a.start - b.start);
}
function rangeAt(ranges: readonly TokenRange[], index: number): TokenRange | undefined {
  return ranges.find(range => index >= range.start && index <= range.end);
}
/** Recognize an unconditional return at method level; returns inside blocks/callbacks are not terminal for the method. */
function directMethodReturn(tokens: Token[], handler: HandlerInfo): number {
  let curlyDepth = 0;
  for (let i = handler.bodyStart; i < handler.bodyEnd; i += 1) {
    const value = tokens[i]!.value;
    if (value === "return" && curlyDepth === 0 && (i === handler.bodyStart || [";", "{", "}"].includes(tokens[i - 1]!.value))) return i;
    if (value === "{") curlyDepth += 1;
    else if (value === "}") curlyDepth = Math.max(0, curlyDepth - 1);
  }
  return -1;
}
function directMethodReturnEnd(tokens: Token[], handler: HandlerInfo): number {
  const start = directMethodReturn(tokens, handler);
  if (start < 0) return -1;
  let round = 0, square = 0, curly = 0;
  for (let i = start + 1; i < handler.bodyEnd; i += 1) {
    const value = tokens[i]!.value;
    if (value === ";" && round === 0 && square === 0 && curly === 0) return i;
    if (value === "}" && round === 0 && square === 0 && curly === 0) return i - 1;
    if (value === "(") round += 1; else if (value === ")") round -= 1;
    else if (value === "[") square += 1; else if (value === "]") square -= 1;
    else if (value === "{") curly += 1; else if (value === "}") curly -= 1;
  }
  return handler.bodyEnd - 1;
}
function statementTerminator(tokens: Token[], start: number, end: number): number {
  let round = 0, square = 0, curly = 0;
  for (let i = start; i < end; i += 1) {
    const value = tokens[i]!.value;
    if (value === ";" && round === 0 && square === 0 && curly === 0) return i;
    if (value === "(") round += 1; else if (value === ")") round -= 1;
    else if (value === "[") square += 1; else if (value === "]") square -= 1;
    else if (value === "{") curly += 1; else if (value === "}") curly -= 1;
  }
  return -1;
}
function methodBraceDepth(tokens: Token[], handler: HandlerInfo, index: number): number {
  let depth = 0;
  for (let i = handler.bodyStart; i < index; i += 1) {
    if (tokens[i]!.value === "{") depth += 1;
    else if (tokens[i]!.value === "}") depth = Math.max(0, depth - 1);
  }
  return depth;
}
function simpleQueryAssignment(tokens: Token[], handler: HandlerInfo, operationIndex: number): { name: string; start: number; end: number; startIndex: number; endIndex: number } | null {
  let startIndex = operationIndex;
  while (startIndex > handler.bodyStart && tokens[startIndex - 1]!.value !== ";" && !["{", "}"].includes(tokens[startIndex - 1]!.value)) startIndex -= 1;
  const target = tokens[startIndex];
  if (!target || target.kind !== "identifier" || !/^\$[A-Za-z_][\w]*$/u.test(target.value) || tokens[startIndex + 1]?.value !== "=" || methodBraceDepth(tokens, handler, startIndex) !== 0) return null;
  const endIndex = statementTerminator(tokens, startIndex, handler.bodyEnd);
  if (endIndex < operationIndex) return null;
  const name = target.value;
  const mutationTokens = new Set(["=", "+=", "-=", "*=", "/=", ".=", "??=", "%=", "**=", "|=", "&=", "^=", "<<=", ">>=", "++", "--"]);
  for (let i = handler.bodyStart; i < startIndex; i += 1) {
    if (tokens[i]!.value === name) return null;
  }
  for (let i = startIndex + 1; i <= endIndex; i += 1) {
    if (tokens[i]!.value === name && (mutationTokens.has(tokens[i + 1]?.value ?? "") || ["++", "--", "&"].includes(tokens[i - 1]?.value ?? ""))) return null;
  }
  const operators = new Set(["&&", "||", "??", "?", "+", "-", "*", "/", "%", ".", "==", "===", "!=", "!==", "<", ">", "<=", ">=", "and", "or", "xor"]);
  let round = 0, square = 0, curly = 0;
  for (let i = startIndex + 2; i < endIndex; i += 1) {
    const value = tokens[i]!.value;
    if (round === 0 && square === 0 && curly === 0 && operators.has(value.toLowerCase())) return null;
    if (value === "(") round += 1; else if (value === ")") round -= 1;
    else if (value === "[") square += 1; else if (value === "]") square -= 1;
    else if (value === "{") curly += 1; else if (value === "}") curly -= 1;
  }
  return { name, start: target.start, end: tokens[endIndex]!.end, startIndex, endIndex };
}
function unchangedLocalBeforeCondition(tokens: Token[], name: string, afterIndex: number, beforeIndex: number): boolean {
  for (let i = afterIndex + 1; i < beforeIndex; i += 1) {
    if (tokens[i]!.value === name) return false;
  }
  return true;
}
function splitTop(tokens: Token[], start: number, end: number): Token[][] {
  const out: Token[][] = []; let part: Token[] = [], round = 0, square = 0, curly = 0;
  for (let i = start; i < end; i += 1) {
    const value = tokens[i]!.value;
    if (value === "," && round === 0 && square === 0 && curly === 0) { out.push(part); part = []; continue; }
    if (value === "(") round += 1; else if (value === ")") round -= 1;
    else if (value === "[") square += 1; else if (value === "]") square -= 1;
    else if (value === "{") curly += 1; else if (value === "}") curly -= 1;
    part.push(tokens[i]!);
  }
  if (part.length) out.push(part); return out;
}
function literalString(tokens: Token[]): string | null { return tokens.length === 1 && tokens[0]!.kind === "string" ? tokens[0]!.value : null; }
function simpleArrayStrings(tokens: Token[]): string[] | null {
  if (tokens[0]?.value !== "[" || tokens.at(-1)?.value !== "]") return null;
  const parts = splitTop(tokens, 1, tokens.length - 1), values: string[] = [];
  for (const part of parts) { const value = literalString(part); if (value === null) return null; values.push(value); }
  return values;
}
function callArgs(tokens: Token[], openIndex: number): { args: Token[][]; close: number } | null {
  const close = matching(tokens, openIndex); return close < 0 ? null : { args: splitTop(tokens, openIndex + 1, close), close };
}
function routeMethods(method: string, args: Token[][]): string[] | null {
  if (method === "match") return args[0] ? simpleArrayStrings(args[0])?.map(item => item.toUpperCase()) ?? null : null;
  return [method.toLowerCase()];
}
function classAction(tokens: Token[]): { controller: string; controllerRef: string; action: string } | null {
  if (tokens[0]?.value !== "[" || tokens.at(-1)?.value !== "]") return null;
  const parts = splitTop(tokens, 1, tokens.length - 1);
  if (parts.length !== 2 || parts[0]!.at(-1)?.value !== "class" || parts[1]!.length !== 1 || parts[1]![0]!.kind !== "string") return null;
  const classToken = parts[0]!.slice(0, -2).map(token => token.value).join("").replace(/^\\/u, "");
  const controller = classToken.split("\\").filter(Boolean).at(-1);
  return controller ? { controller, controllerRef: classToken, action: parts[1]![0]!.value } : null;
}
function joinPrefix(prefix: string, child: string): string { return `/${[prefix, child].map(x => x.replace(/^\/+|\/+$/gu, "")).filter(Boolean).join("/")}` || "/"; }
function applicationPhpSource(path: string): boolean {
  return !/(?:^|\/)(?:vendor|node_modules|generated|storage|tests?|fixtures?|mocks?|build|dist)(?:\/|$)/iu.test(path.replaceAll("\\", "/"));
}
function optionsScope(tokens: Token[], scope: GroupScope, limitations: Array<{ filePath: string; reason: string }>, filePath: string): GroupScope {
  const next = { ...scope, middleware: [...scope.middleware] };
  for (const part of splitTop(tokens, 1, tokens.length - 1)) {
    const arrow = part.findIndex(token => token.value === "=>"); if (arrow < 0) continue;
    const key = literalString(part.slice(0, arrow)), value = part.slice(arrow + 1);
    if (key === "prefix") {
      const parsed = literalString(value);
      if (parsed !== null) next.prefix = joinPrefix(next.prefix, parsed);
      else { next.prefixUnknown = true; limitations.push({ filePath, reason: "Route group memiliki prefix dinamis; endpoint di dalamnya tidak ditampilkan karena path tidak dapat dibuktikan." }); }
    }
    if (key === "middleware") {
      const literal = literalString(value), strings = literal === null ? simpleArrayStrings(value) : [literal];
      if (strings) next.middleware.push(...strings);
      else { next.middlewareUnknown = true; limitations.push({ filePath, reason: "Route group memiliki middleware dinamis; pengenal aktor atau autentikasi untuk route turunannya tidak disimpulkan." }); }
    }
  }
  return next;
}
function closureBody(tokens: Token[], start: number, end: number): { from: number; to: number } | null {
  for (let i = start; i < end; i += 1) {
    if (tokens[i]!.value !== "function") continue;
    let brace = i + 1; while (brace < end && tokens[brace]!.value !== "{") brace += 1;
    if (brace >= end) return null;
    const close = matching(tokens, brace, "{", "}"); return close > brace && close < end ? { from: brace + 1, to: close } : null;
  }
  return null;
}

function parseRouteStatements(tokens: Token[], start: number, end: number, scope: GroupScope, out: RouteInfo[], limitations: Array<{ filePath: string; reason: string }>, filePath: string, imports: Map<string, string>): void {
  for (let i = start; i + 3 < end; i += 1) {
    const classRef = tokens[i]!.value.replace(/^\\/u, ""), shortName = classRef.split("\\").at(-1)?.toLowerCase();
    const imported = shortName ? imports.get(shortName) : undefined;
    const candidate = shortName === "route" || imported !== undefined;
    if (!candidate || tokens[i + 1]!.value !== "::" || tokens[i + 3]!.value !== "(") continue;
    const resolvedFacade = imported ?? (classRef.includes("\\") ? classRef : "Illuminate\\Support\\Facades\\Route");
    const method = tokens[i + 2]!.value.toLowerCase(); const parsed = callArgs(tokens, i + 3); if (!parsed) continue;
    if (resolvedFacade.toLowerCase() !== "illuminate\\support\\facades\\route") {
      limitations.push({ filePath, reason: `Deklarasi ${tokens[i]!.value}::${method} berasal dari class yang tidak teridentifikasi sebagai Laravel Route facade; alur diabaikan.` });
      i = parsed.close; continue;
    }
    if (method === "group") {
      const local = parsed.args[0]?.[0]?.value === "[" ? optionsScope(parsed.args[0]!, scope, limitations, filePath) : { ...scope, middleware: [...scope.middleware] };
      if (parsed.args[0]?.[0]?.value !== "[") {
        local.prefixUnknown = true; local.middlewareUnknown = true;
        limitations.push({ filePath, reason: "Konfigurasi Route::group tidak literal; prefix dan middleware tidak disimpulkan dan route turunan disembunyikan." });
      }
      const closure = closureBody(tokens, i + 4, parsed.close);
      if (closure) { parseRouteStatements(tokens, closure.from, closure.to, local, out, limitations, filePath, imports); i = closure.to; }
      else { limitations.push({ filePath, reason: "Route group memakai callback dinamis yang tidak bisa ditelusuri." }); i = parsed.close; }
      continue;
    }
    if (["prefix", "middleware", "domain", "name", "where", "withoutmiddleware"].includes(method)) {
      const local = { ...scope, middleware: [...scope.middleware] };
      if (method === "prefix" && parsed.args[0]) {
        const value = literalString(parsed.args[0]);
        if (value !== null) local.prefix = joinPrefix(local.prefix, value);
        else { local.prefixUnknown = true; limitations.push({ filePath, reason: "Route memiliki prefix dinamis; endpoint tidak ditampilkan karena path tidak dapat dibuktikan." }); }
      }
      if (method === "middleware" && parsed.args[0]) {
        const literal = literalString(parsed.args[0]), values = literal === null ? simpleArrayStrings(parsed.args[0]!) : [literal];
        if (values) local.middleware.push(...values);
        else { local.middlewareUnknown = true; limitations.push({ filePath, reason: "Route memiliki middleware dinamis; autentikasi dan aktor tidak disimpulkan." }); }
      }
      if (method === "domain" && parsed.args[0] && literalString(parsed.args[0]) === null) limitations.push({ filePath, reason: "Route domain dinamis tidak dapat ditentukan; route tetap dicatat berdasarkan path literal saja." });
      let cursor = parsed.close + 1, chainEnd = cursor;
      while (cursor + 1 < end && tokens[cursor]!.value === "->" && tokens[cursor + 2]?.value === "(") {
        const chainStart = cursor;
        const chainMethod = tokens[cursor + 1]!.value.toLowerCase(), chain = callArgs(tokens, cursor + 2); if (!chain) break;
        if (chainMethod === "prefix" && chain.args[0]) {
          const value = literalString(chain.args[0]);
          if (value !== null) local.prefix = joinPrefix(local.prefix, value);
          else { local.prefixUnknown = true; limitations.push({ filePath, reason: "Fluent Route memiliki prefix dinamis; endpoint tidak ditampilkan karena path tidak dapat dibuktikan." }); }
        }
        if (chainMethod === "middleware" && chain.args[0]) {
          const literal = literalString(chain.args[0]), values = literal === null ? simpleArrayStrings(chain.args[0]!) : [literal];
          if (values) local.middleware.push(...values);
          else { local.middlewareUnknown = true; limitations.push({ filePath, reason: "Fluent Route memiliki middleware dinamis; autentikasi dan aktor tidak disimpulkan." }); }
        }
        if (chainMethod === "domain" && chain.args[0] && literalString(chain.args[0]) === null) limitations.push({ filePath, reason: "Fluent Route memiliki domain dinamis; domain tidak disimpulkan dari path." });
        chainEnd = chain.close + 1; cursor = chain.close + 1;
        if (chainMethod === "group") {
          const closure = closureBody(tokens, chainStart + 3, chain.close);
          if (closure) { parseRouteStatements(tokens, closure.from, closure.to, local, out, limitations, filePath, imports); i = closure.to; }
          else { limitations.push({ filePath, reason: "Route group memakai callback dinamis yang tidak bisa ditelusuri." }); i = chain.close; }
          break;
        }
      }
      if (chainEnd > parsed.close + 1) i = Math.max(i, chainEnd - 1);
      else limitations.push({ filePath, reason: `Route ${method} memakai fluent modifier di luar group; endpoint belum ditautkan.` });
      continue;
    }
    const resource = method === "resource" || method === "apiresource";
    const methods = routeMethods(method, parsed.args); const pathArg = method === "match" ? parsed.args[1] : parsed.args[0];
    const path = pathArg ? literalString(pathArg) : null;
    const actionArg = parsed.args.find(arg => classAction(arg) !== null);
    const classConstant = parsed.args[1];
    const resourceType = resource && classConstant?.length === 3 && classConstant[0]?.kind === "identifier" &&
      classConstant[1]?.value === "::" && classConstant[2]?.value.toLowerCase() === "class" ? classConstant[0] : undefined;
    const action = resourceType ? {
      controller: resourceType.value.split("\\").at(-1)!,
      controllerRef: resourceType.value.replace(/^\\/u, ""),
      action: "",
    } : actionArg ? classAction(actionArg) : null;
    if (!path || !action || (resource ? !resourceType || !/^[a-z0-9_-]+$/iu.test(path) || parsed.args.length !== 2 : !methods?.length)) {
      if (["get", "post", "put", "patch", "delete", "head", "options", "match", "any"].includes(method)) limitations.push({ filePath, reason: `Route ${method.toUpperCase()} dinamis atau callback tidak dapat ditautkan ke controller secara statis.` });
      else if (["resource", "apiresource", "controller", "redirect", "view", "fallback"].includes(method)) limitations.push({ filePath, reason: `Deklarasi Route::${method} belum diperluas menjadi endpoint; alurnya tidak ditampilkan sebagai fakta.` });
      else limitations.push({ filePath, reason: `Deklarasi Route::${method} belum didukung; alurnya tidak ditampilkan sebagai fakta.` });
      i = parsed.close; continue;
    }
    if (scope.prefixUnknown) { i = parsed.close; continue; }
    const routeScope = { ...scope, middleware: [...scope.middleware] };
    let routeEnd = parsed.close, modifier = parsed.close + 1;
    let resourceParameter: string | null = null;
    let resourceSupported = true;
    const resourceFilters: Array<{ include: boolean; actions: string[] }> = [];
    while (modifier + 2 < end && tokens[modifier]!.value === "->" && tokens[modifier + 2]!.value === "(") {
      const name = tokens[modifier + 1]!.value.toLowerCase(), call = callArgs(tokens, modifier + 2);
      if (!call) break;
      routeEnd = call.close;
      if (name === "middleware" && call.args[0]) {
        const literal = literalString(call.args[0]), values = literal === null ? simpleArrayStrings(call.args[0]!) : [literal];
        if (values) routeScope.middleware.push(...values);
        else { routeScope.middlewareUnknown = true; limitations.push({ filePath, reason: "Route-level middleware dinamis; autentikasi dan aktor tidak disimpulkan." }); }
      } else if (name === "withoutmiddleware") {
        const literal = call.args[0] ? literalString(call.args[0]!) : null, values = literal === null && call.args[0] ? simpleArrayStrings(call.args[0]!) : literal === null ? null : [literal];
        if (values) routeScope.middleware = routeScope.middleware.filter(value => !values.includes(value));
        else { routeScope.middlewareUnknown = true; limitations.push({ filePath, reason: "Route-level withoutMiddleware dinamis; status autentikasi tidak disimpulkan." }); }
      } else if (resource && (name === "only" || name === "except")) {
        const actions = call.args[0] && simpleArrayStrings(call.args[0]);
        if (call.args.length !== 1 || !actions) resourceSupported = false;
        else resourceFilters.push({ include: name === "only", actions });
      } else if (resource && name === "parameters") {
        const options = call.args[0];
        if (call.args.length !== 1 || !options || options[0]?.value !== "[" || options.at(-1)?.value !== "]") resourceSupported = false;
        else {
          const mapping = splitTop(options, 1, options.length - 1).find(part => part[1]?.value === "=>" && literalString(part.slice(0, 1)) === path);
          resourceParameter = mapping ? literalString(mapping.slice(2)) : null;
          if (resourceParameter && !/^[a-z_][a-z0-9_-]*$/iu.test(resourceParameter)) resourceSupported = false;
        }
      } else if (resource && !["name", "names", "where", "scoped", "withtrashed"].includes(name)) {
        resourceSupported = false;
      }
      modifier = call.close + 1;
    }
    if (routeScope.middlewareUnknown) limitations.push({ filePath, reason: `Route ${method.toUpperCase()} ${path} memiliki middleware dinamis; endpoint dicatat dengan aktor generik tanpa klaim akses publik atau terautentikasi.` });
    const emit = (verbs: string[], uri: string, handler: string) =>
      out.push({ filePath, methods: verbs, path: joinPrefix(routeScope.prefix, uri), controller: action.controller, controllerRef: action.controllerRef, action: handler, start: tokens[i]!.start, end: tokens[routeEnd]!.end, scope: routeScope });
    if (!resource) emit(methods!, path, action.action);
    else if (!resourceSupported) limitations.push({ filePath, reason: "Resource route has dynamic or unsupported modifiers; endpoints are omitted." });
    else {
      const actions: Array<[string, string[], string]> = [
        ["index", ["GET"], ""], ["create", ["GET"], "/create"], ["store", ["POST"], ""],
        ["show", ["GET"], "/{parameter}"], ["edit", ["GET"], "/{parameter}/edit"],
        ["update", ["PUT", "PATCH"], "/{parameter}"], ["destroy", ["DELETE"], "/{parameter}"],
      ];
      const selected = actions.filter(([handler]) => (method === "resource" || !["create", "edit"].includes(handler)) &&
        resourceFilters.every(filter => filter.actions.includes(handler) === filter.include));
      if (!resourceParameter && selected.some(([, , suffix]) => suffix.includes("{parameter}"))) {
        limitations.push({ filePath, reason: "Resource member endpoints are omitted because the route has no literal parameter mapping." });
      }
      for (const [handler, verbs, suffix] of selected) {
        if (suffix.includes("{parameter}") && !resourceParameter) continue;
        emit(verbs, path + suffix.replace("parameter", resourceParameter?.replaceAll("-", "_") ?? ""), handler);
      }
    }
    i = routeEnd;
  }
}
function findHandlers(tokens: Token[]): Map<string, HandlerInfo[]> {
  const map = new Map<string, HandlerInfo[]>();
  for (let i = 0; i + 3 < tokens.length; i += 1) {
    if (tokens[i]!.value !== "function" || tokens[i + 1]!.value !== "&" && tokens[i + 1]!.value !== "(" && !/^[A-Za-z_]/u.test(tokens[i + 1]!.value)) continue;
    let nameAt = i + 1; if (tokens[nameAt]!.value === "&") nameAt += 1;
    if (tokens[nameAt]!.value === "(") continue;
    const name = tokens[nameAt]!.value.toLowerCase(); let open = nameAt + 1; while (open < tokens.length && tokens[open]!.value !== "{") open += 1;
    const close = matching(tokens, open, "{", "}"); if (close < 0) continue;
    const list = map.get(name) ?? []; list.push({ start: tokens[i]!.start, end: tokens[close]!.end, nameStart: tokens[nameAt]!.start, nameEnd: tokens[nameAt]!.end, bodyStart: open + 1, bodyEnd: close }); map.set(name, list); i = nameAt;
  }
  return map;
}
function routeClassImports(source: string): Map<string, string> {
  const tokens = lex(source), imports = new Map<string, string>();
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i]!.value !== "use" || tokens[i + 1]!.value === "(" || ["function", "const"].includes(tokens[i + 1]!.value.toLowerCase())) continue;
    let end = i + 1; while (end < tokens.length && tokens[end]!.value !== ";") end += 1;
    const name = tokens[i + 1]!.value.replace(/^\\/u, "");
    if (!name || name === "{") continue;
    const aliasAt = tokens.slice(i + 2, end).findIndex(token => token.value.toLowerCase() === "as");
    const alias = aliasAt >= 0 ? tokens[i + 2 + aliasAt + 1]?.value : name.split("\\").at(-1);
    if (alias) imports.set(alias.toLowerCase(), name);
    i = end;
  }
  return imports;
}
function resolveControllerPath(controllerRef: string, routeSource: string, classIndex: PhpClassSource[]): string | null {
  const imports = routeClassImports(routeSource), namespace = imports.get(controllerRef.split("\\")[0]!.toLowerCase());
  const resolved = namespace ? [namespace, ...controllerRef.split("\\").slice(1)].join("\\") : controllerRef;
  const exact = classIndex.filter(item => `${item.classInfo.namespace ? `${item.classInfo.namespace}\\` : ""}${item.classInfo.name}`.toLowerCase() === resolved.toLowerCase());
  return exact.length === 1 ? exact[0]!.filePath : null;
}
function phpClassDeclaration(source: string): { name: string; start: number; end: number } | null {
  const tokens = lex(source);
  for (let i = 0; i + 1 < tokens.length; i += 1) if (tokens[i]!.value === "class" && tokens[i + 1]!.kind === "identifier") return { name: tokens[i + 1]!.value, start: tokens[i]!.start, end: tokens[i + 1]!.end };
  return null;
}
function phpClassName(source: string): string | null { return phpClassDeclaration(source)?.name ?? null; }
function eloquentClass(source: string): { name: string; start: number; end: number; proven: boolean } | null {
  const tokens = lex(source), classInfo = phpClasses(source)[0];
  if (!classInfo) return null;
  const imports = routeClassImports(source);
  const classIndex = tokens.findIndex(token => token.start === classInfo.start && token.value === "class");
  if (classIndex < 0) return null;
  const name = tokens[classIndex + 1]!;
  let cursor = classIndex + 2, parent: string | null = null;
  while (cursor < tokens.length && tokens[cursor]!.value !== "{") {
    if (tokens[cursor]!.value === "extends" && tokens[cursor + 1]?.kind === "identifier") parent = tokens[cursor + 1]!.value;
    cursor += 1;
  }
  const resolvedParent = parent ? resolvePhpClassRef(parent, classInfo.namespace, imports).toLowerCase() : null;
  const knownEloquentParents = new Set([
    "illuminate\\database\\eloquent\\model",
    "illuminate\\database\\eloquent\\relations\\pivot",
    "illuminate\\foundation\\auth\\user",
  ]);
  return { name: name.value, start: tokens[classIndex]!.start, end: name.end, proven: resolvedParent !== null && knownEloquentParents.has(resolvedParent) };
}
function phpClasses(source: string): PhpClass[] {
  const tokens = lex(source), result: PhpClass[] = [];
  let namespace = "";
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i]!.value === "namespace") {
      let end = i + 1; while (end < tokens.length && tokens[end]!.value !== ";" && tokens[end]!.value !== "{") end += 1;
      namespace = tokens.slice(i + 1, end).map(token => token.value).join("").replace(/^\\|\\$/gu, "");
      continue;
    }
    if (tokens[i]!.value !== "class" || tokens[i + 1]!.kind !== "identifier" || tokens[i - 1]?.value === "new") continue;
    let open = i + 2;
    while (open < tokens.length && tokens[open]!.value !== "{" && tokens[open]!.value !== ";") open += 1;
    if (tokens[open]?.value !== "{") continue;
    const close = matching(tokens, open, "{", "}"); if (close < 0) continue;
    const methods = new Map<string, PhpMethod[]>();
    for (let j = open + 1; j < close; j += 1) {
      if (tokens[j]!.value !== "function") continue;
      let nameAt = j + 1; if (tokens[nameAt]?.value === "&") nameAt += 1;
      if (!tokens[nameAt] || tokens[nameAt]!.kind !== "identifier" || tokens[nameAt + 1]?.value !== "(") continue;
      const paramsClose = matching(tokens, nameAt + 1); if (paramsClose < 0) continue;
      let bodyOpen = paramsClose + 1; while (bodyOpen < close && tokens[bodyOpen]!.value !== "{" && tokens[bodyOpen]!.value !== ";") bodyOpen += 1;
      if (tokens[bodyOpen]?.value !== "{") { j = bodyOpen; continue; }
      const bodyClose = matching(tokens, bodyOpen, "{", "}"); if (bodyClose < 0) continue;
      let visibility: PhpMethod["visibility"] = null;
      for (let before = j - 1; before >= Math.max(open + 1, j - 7); before -= 1) {
        const value = tokens[before]!.value.toLowerCase();
        if (["public", "protected", "private"].includes(value)) { visibility = value as NonNullable<PhpMethod["visibility"]>; break; }
        if ([";", "{", "}"].includes(value)) break;
      }
      const name = tokens[nameAt]!.value.toLowerCase();
      const method: PhpMethod = {
        name, visibility,
        start: tokens[j]!.start, end: tokens[bodyClose]!.end,
        nameStart: tokens[nameAt]!.start, nameEnd: tokens[nameAt]!.end,
        bodyStart: bodyOpen + 1, bodyEnd: bodyClose,
        parameters: splitTop(tokens, nameAt + 2, paramsClose),
      };
      const list = methods.get(name) ?? []; list.push(method); methods.set(name, list); j = bodyClose;
    }
    result.push({ name: tokens[i + 1]!.value, namespace, start: tokens[i]!.start, end: tokens[close]!.end, bodyStart: open + 1, bodyEnd: close, methods });
    i = close;
  }
  return result;
}
function resolvePhpClassRef(reference: string, namespace: string, imports: Map<string, string>): string {
  const absolute = reference.startsWith("\\"), clean = reference.replace(/^\\/u, "");
  if (absolute) return clean;
  const [first, ...rest] = clean.split("\\");
  const imported = imports.get(first!.toLowerCase());
  if (imported) return [imported, ...rest].join("\\");
  return namespace ? `${namespace}\\${clean}` : clean;
}
function isServicePath(path: string): boolean { return applicationPhpSource(path) && /(?:^|\/)Services?\//iu.test(path) && path.endsWith(".php"); }
function buildServiceIndex(paths: string[], sources: Readonly<Record<string, Uint8Array>>): ServiceClass[] {
  const result: ServiceClass[] = [];
  for (const filePath of paths.filter(isServicePath)) {
    const bytes = sources[filePath]!, source = new TextDecoder().decode(bytes);
    for (const classInfo of phpClasses(source)) result.push({ filePath, bytes, source, classInfo });
  }
  return result;
}
function buildPhpClassIndex(paths: string[], sources: Readonly<Record<string, Uint8Array>>): PhpClassSource[] {
  const result: PhpClassSource[] = [];
  for (const filePath of paths.filter(path => applicationPhpSource(path) && path.endsWith(".php"))) {
    const bytes = sources[filePath]!, source = new TextDecoder().decode(bytes);
    for (const classInfo of phpClasses(source)) result.push({ filePath, bytes, source, classInfo });
  }
  return result;
}
function resolveIndexedClass(reference: string, index: PhpClassSource[]): PhpClassSource | null {
  const exact = index.filter(item => `${item.classInfo.namespace ? `${item.classInfo.namespace}\\` : ""}${item.classInfo.name}`.toLowerCase() === reference.toLowerCase());
  if (exact.length === 1) return exact[0]!;
  return null;
}
function phpNamespace(source: string): string { return phpClasses(source)[0]?.namespace ?? ""; }
function parseMiddlewareAliases(paths: string[], sources: Readonly<Record<string, Uint8Array>>): Map<string, MiddlewareAlias | null> {
  const aliases = new Map<string, MiddlewareAlias | null>();
  const invalidateDynamic = (tokens: Token[], start: number, end: number) => {
    for (const key of aliases.keys()) aliases.set(key, null);
    for (let i = start; i + 1 < end; i += 1) {
      const key = literalString([tokens[i]!]);
      if (key !== null && tokens[i + 1]!.value === "=>") aliases.set(key.toLowerCase(), null);
    }
  };
  const files = paths.filter(path => applicationPhpSource(path) && (/(?:^|\/)bootstrap\/app\.php$/u.test(path) || /(?:^|\/)app\/Http\/Kernel\.php$/u.test(path)));
  for (const filePath of files) {
    const bytes = sources[filePath]!, source = new TextDecoder().decode(bytes), tokens = lex(source), imports = routeClassImports(source), namespace = phpNamespace(source);
    const register = (open: number, close: number) => {
      for (const entry of splitTop(tokens, open + 1, close)) {
        const arrow = entry.findIndex(token => token.value === "=>"), name = arrow > 0 ? literalString(entry.slice(0, arrow)) : null;
        if (!name) continue;
        const classAt = entry.findIndex((token, index) => token.value === "::" && entry[index + 1]?.value.toLowerCase() === "class");
        const reference = classAt > arrow ? resolvePhpClassRef(entry.slice(arrow + 1, classAt).map(token => token.value).join(""), namespace, imports) : null;
        const value: MiddlewareAlias = { classRef: reference, filePath, start: entry[0]!.start, end: entry.at(-1)!.end };
        const key = name.toLowerCase(), prior = aliases.get(key);
        aliases.set(key, prior === undefined ? value : prior && prior.classRef === value.classRef ? prior : null);
      }
    };
    for (let i = 0; i + 2 < tokens.length; i += 1) {
      if (tokens[i]!.value.toLowerCase() === "alias" && tokens[i + 1]!.value === "(") {
        const call = callArgs(tokens, i + 1), argument = call?.args[0];
        if (call && argument) {
          const open = argument[0]?.value === "[" ? i + 2 : -1;
          const close = open >= 0 ? matching(tokens, open, "[", "]") : -1;
          if (close > open && close === i + 1 + argument.length) register(open, close);
          else invalidateDynamic(tokens, i + 2, call.close);
          i = call.close;
        }
      }
      if (["$routeMiddleware", "$middlewareAliases"].includes(tokens[i]!.value) && tokens[i + 1]?.value === "=") {
        const right = i + 2;
        let end = right; while (end < tokens.length && tokens[end]!.value !== ";") end += 1;
        const open = tokens[right]?.value === "[" ? right : -1;
        const close = tokens[open]?.value === "[" ? matching(tokens, open, "[", "]") : -1;
        if (close > open && close === end - 1) register(open, close);
        else invalidateDynamic(tokens, right, end);
        i = end;
      }
    }
  }
  return aliases;
}
function serviceClassFor(reference: string, services: ServiceClass[]): ServiceClass | null {
  const resolved = reference.toLowerCase();
  const exact = services.filter(item => `${item.classInfo.namespace ? `${item.classInfo.namespace}\\` : ""}${item.classInfo.name}`.toLowerCase() === resolved);
  if (exact.length === 1) return exact[0]!;
  return null;
}
function serviceLike(reference: string): boolean {
  return /(?:^|\\)(?:[\w]+Service|[\w]+ServiceInterface|[\w]+Manager|[\w]+Processor|[\w]+Gateway)$/iu.test(reference) || /(?:^|\\)Services?\\/iu.test(reference);
}
function ccmMethodNode(nodes: readonly CcmNode[], filePath: string, source: string, method: HandlerInfo, methodName: string): CcmNode | null {
  const startByte = Buffer.byteLength(source.slice(0, method.start), "utf8"), endByte = Buffer.byteLength(source.slice(0, method.end), "utf8");
  const matches = nodes.filter(node => node.kind === "Method" && node.filePath === filePath && node.name.toLowerCase() === methodName.toLowerCase() &&
    node.location !== null && node.location.startByte <= startByte && node.location.endByte >= endByte);
  return matches.length === 1 ? matches[0]! : null;
}
function exactCcmMethodCall(ccm: SemanticInput["ccm"], sourceNode: CcmNode | null, targetNode: CcmNode | null,
  callFilePath: string, callSource: string, callStart: number, callEnd: number): CcmEdge | null {
  if (!sourceNode || !targetNode) return null;
  const startByte = Buffer.byteLength(callSource.slice(0, callStart), "utf8"), endByte = Buffer.byteLength(callSource.slice(0, callEnd), "utf8");
  const matches = ccm.edges.filter(edge => edge.kind === "CALLS" && edge.resolution === "Exact" && edge.sourceId === sourceNode.id && edge.targetId === targetNode.id &&
    edge.evidence.some(span => span.filePath === callFilePath && span.startByte >= startByte && span.endByte <= endByte));
  return matches.length === 1 ? matches[0]! : null;
}
function modelIndex(paths: string[], sources: Readonly<Record<string, Uint8Array>>): ModelInfo[] {
  return paths.filter(path => applicationPhpSource(path) && /(?:^|\/)Models?\/.+\.php$/u.test(path)).flatMap(path => {
    const sourceBytes = sources[path]!, source = new TextDecoder().decode(sourceBytes), declaration = phpClasses(source)[0], eloquent = eloquentClass(source);
    return declaration ? [{ path, name: declaration.name, namespace: declaration.namespace, fullName: declaration.namespace ? `${declaration.namespace}\\${declaration.name}` : declaration.name,
      start: declaration.start, end: declaration.end, eloquent: eloquent?.proven === true, overriddenMethods: new Set(declaration.methods.keys()) }] : [];
  });
}

function addEloquentModelRelations(fragment: SemanticFragment, input: SemanticInput, models: ModelInfo[]): void {
  const directRelations = new Set(["belongsTo", "belongsToMany", "hasOne", "hasMany"]);
  const modelsByClass = new Map<string, ModelInfo | null>();
  for (const model of models) {
    const key = model.fullName.toLowerCase();
    modelsByClass.set(key, model.eloquent && !modelsByClass.has(key) ? model : null);
  }
  const stores = new Map(fragment.nodes.filter(node => node.kind === "store").map(node => [node.id, node]));
  const relations = new Map<string, SemanticEdge>();
  const sources = new Map(models.flatMap(model => model.eloquent ? [[model, new TextDecoder().decode(input.sources[model.path]!)] as const] : []));
  for (const [model, source] of sources) {
    const tokens = lex(source);
    const declaration = phpClasses(source)[0];
    if (!declaration) continue;
    const imports = routeClassImports(source);
    const sourceId = semanticId("store", model.path, 0, `eloquent:${model.name}`);
    const keepStore = (candidate: ModelInfo, id: string) => {
      if (stores.has(id)) return;
      const node: SemanticNode = { id, kind: "store", label: humanLabel(candidate.name), featureId: null, confidence: "proven", technicalNodeIds: [],
        reason: "Data entity declared by an Eloquent model with recognized framework inheritance.",
        evidence: [evidenceSpan(candidate.path, input.sources[candidate.path]!, candidate.start, candidate.end, "declaration")] };
      stores.set(id, node);
      fragment.nodes.push(node);
    };
    for (const [methodName, methods] of declaration.methods) {
      if (methods.length !== 1 || methods[0]?.visibility === "private" || methods[0]?.visibility === "protected") continue;
      const method = methods[0]!;
      const prefix = tokens.slice(method.bodyStart, method.bodyStart + 8);
      if (prefix[0]?.value !== "return" || prefix[1]?.value !== "$this" || prefix[2]?.value !== "->" || !directRelations.has(prefix[3]?.value ?? "") ||
        prefix[4]?.value !== "(" || prefix[5]?.kind !== "identifier" || prefix[6]?.value !== "::" || prefix[7]?.value.toLowerCase() !== "class" ||
        model.overriddenMethods.has(prefix[3]!.value.toLowerCase())) continue;
      const args = callArgs(tokens, method.bodyStart + 4);
      if (!args || tokens[args.close + 1]?.value !== ";" || args.args[0]?.length !== 3) continue;
      const target = modelsByClass.get(resolvePhpClassRef(prefix[5]!.value, model.namespace, imports).toLowerCase());
      if (!target || target === model) continue;
      const targetId = semanticId("store", target.path, 0, `eloquent:${target.name}`);
      keepStore(model, sourceId);
      keepStore(target, targetId);
      const evidence = evidenceSpan(model.path, input.sources[model.path]!, prefix[1]!.start, tokens[args.close]!.end, "reference");
      const pair = [sourceId, targetId].sort();
      const key = pair.join("\0");
      const existing = relations.get(key);
      if (existing) existing.evidence = compactEvidence([...existing.evidence, evidence]);
      else {
        const id = semanticEdgeId(model.path, evidence.startByte, `eloquent-association:${methodName}:${key}`);
        relations.set(key, { id, source: pair[0]!, target: pair[1]!, label: "references data object", confidence: "proven",
          reason: "An Eloquent relationship method names a resolved model class. Cardinality and physical constraints are not inferred from the ArchiMate association.", evidence: [evidence] });
      }
    }
  }
  fragment.edges.push(...relations.values());
}

function addLaravelMigrationFields(fragment: SemanticFragment, input: SemanticInput, models: ModelInfo[], paths: string[]): void {
  type Field = NonNullable<SemanticNode["dataFields"]>[number];
  const tables = new Map<string, Map<string, Field>>();
  const unsupported = new Set<string>();
  const fieldTypes = new Set(["bigInteger", "boolean", "char", "date", "dateTime", "dateTimeTz", "decimal", "double", "enum", "float", "foreignId", "increments", "integer", "ipAddress", "json", "jsonb", "longText", "mediumText", "smallInteger", "string", "text", "time", "timestamp", "timestampTz", "tinyInteger", "unsignedBigInteger", "unsignedInteger", "uuid"]);
  const literal = (token: Token | undefined) => token?.kind === "string" && /^[A-Za-z_]\w*$/u.test(token.value) ? token.value : null;
  for (const path of paths.filter(path => applicationPhpSource(path) && /(?:^|\/)database\/migrations\/\d[\w-]*\.php$/u.test(path))) {
    const bytes = input.sources[path]!, source = new TextDecoder().decode(bytes), tokens = lex(source);
    const imports = routeClassImports(source);
    const methods = findHandlers(tokens).get("up") ?? [];
    if (methods.length !== 1 || !tokens.some((token, index) => token.value === "extends" &&
      resolvePhpClassRef(tokens[index + 1]?.value ?? "", "", imports).toLowerCase() === "illuminate\\database\\migrations\\migration")) continue;
    const method = methods[0]!;
    const root = path.slice(0, path.lastIndexOf("database/migrations/"));
    let scopeDepth = 0;
    for (let i = method.bodyStart; i < method.bodyEnd; i++) {
      const receiver = tokens[i]!;
      if (receiver.value === "{" && receiver.kind === "symbol") scopeDepth++;
      if (receiver.value === "}" && receiver.kind === "symbol") scopeDepth--;
      if (receiver.kind !== "identifier" || tokens[i + 1]?.value !== "::" || tokens[i + 3]?.value !== "(" ||
        resolvePhpClassRef(receiver.value, "", imports).toLowerCase() !== "illuminate\\support\\facades\\schema" ||
        !["create", "table", "drop", "dropIfExists", "rename"].includes(tokens[i + 2]?.value ?? "")) continue;
      const operation = tokens[i + 2]!.value;
      const callEnd = matching(tokens, i + 3);
      const table = literal(tokens[i + 4]);
      if (!table || callEnd < 0) continue;
      const key = root + table;
      if (operation === "drop" || operation === "dropIfExists" || operation === "rename") {
        unsupported.add(key);
        const target = operation === "rename" ? literal(tokens[i + 6]) : null;
        if (target) unsupported.add(root + target);
        i = callEnd;
        continue;
      }
      const start = i + 4;
      const parameter = tokens[start + 5];
      const simpleClosure = tokens[start + 1]?.value === "," && tokens[start + 2]?.value === "function" && tokens[start + 3]?.value === "(" &&
        tokens[start + 4]?.kind === "identifier" && resolvePhpClassRef(tokens[start + 4]!.value, "", imports).toLowerCase() === "illuminate\\database\\schema\\blueprint" &&
        parameter?.kind === "identifier" && parameter.value.startsWith("$") && tokens[start + 6]?.value === ")" && tokens[start + 7]?.value === "{";
      // A conditional or custom migration cannot be replayed with this small static model.
      if (!simpleClosure || scopeDepth !== 0 || ![";", "}", undefined].includes(tokens[i - 1]?.value) && i !== method.bodyStart) {
        unsupported.add(key); i = callEnd; continue;
      }
      const closureEnd = matching(tokens, start + 7, "{", "}");
      if (closureEnd < 0) { unsupported.add(key); i = callEnd; continue; }
      if (operation === "create" && tables.has(key)) unsupported.add(key);
      if (operation === "table" && !tables.has(key)) { i = callEnd; continue; }
      const fields = tables.get(key) ?? new Map<string, Field>();
      tables.set(key, fields);
      for (let cursor = start + 8; cursor < closureEnd; cursor++) {
        if (tokens[cursor]?.value !== parameter!.value || tokens[cursor + 1]?.value !== "->") {
          // Only direct Blueprint statements are replayed.
          if (tokens[cursor]?.value !== ";") { unsupported.add(key); break; }
          continue;
        }
        const name = tokens[cursor + 2]?.value ?? "";
        const call = callArgs(tokens, cursor + 3);
        if (!call) { unsupported.add(key); break; }
        let end = call.close + 1, optional = false, unknownNullable = false;
        while (tokens[end]?.value === "->") {
          const modifier = callArgs(tokens, end + 2);
          if (!modifier) break;
          if (tokens[end + 1]?.value === "nullable") {
            const flag = modifier.args[0]?.[0]?.value;
            optional = flag !== "false";
            unknownNullable = flag !== undefined && flag !== "true" && flag !== "false";
          }
          end = modifier.close + 1;
        }
        if (tokens[end]?.value !== ";") { unsupported.add(key); break; }
        const column = literal(call.args[0]?.[0]);
        if (name === "dropColumn") {
          const values = call.args.flat().filter(token => !["[", "]", ","].includes(token.value));
          if (!values.length || values.some(token => !literal(token))) { unsupported.add(key); break; }
          for (const token of values) fields.delete(token.value);
        } else if (name === "renameColumn") {
          const next = literal(call.args[1]?.[0]), previous = column ? fields.get(column) : null;
          if (!column || !next) { unsupported.add(key); break; }
          fields.delete(column);
          if (previous) fields.set(next, { ...previous, name: next, evidence: evidenceSpan(path, bytes, tokens[cursor]!.start, tokens[end]!.end, "declaration") });
        } else if (fieldTypes.has(name) || ["id", "timestamps", "softDeletes"].includes(name)) {
          const names = name === "timestamps" ? ["created_at", "updated_at"] : [column ?? (name === "id" ? "id" : name === "softDeletes" ? "deleted_at" : "")];
          if (names.some(field => !field) || unknownNullable) { unsupported.add(key); break; }
          const evidence = evidenceSpan(path, bytes, tokens[cursor]!.start, tokens[end]!.end, "declaration");
          const type = name === "id" ? "Big integer" : name === "timestamps" || name === "softDeletes" ? "Timestamp" : humanLabel(name);
          for (const field of names) fields.set(field, { name: field, type, multiplicity: optional || name === "timestamps" || name === "softDeletes" ? "0..1" : "1", evidence });
        } else if (!["foreign", "unique", "index", "primary", "dropForeign", "dropUnique", "dropIndex", "comment"].includes(name)) {
          unsupported.add(key); break;
        }
        cursor = end;
      }
      i = callEnd;
    }
  }
  const storeById = new Map(fragment.nodes.filter(node => node.kind === "store").map(node => [node.id, node]));
  for (const model of models) {
    if (!model.eloquent || model.overriddenMethods.has("gettable")) continue;
    const store = storeById.get(semanticId("store", model.path, 0, `eloquent:${model.name}`));
    if (!store) continue;
    const source = new TextDecoder().decode(input.sources[model.path]!);
    const tokens = lex(source);
    if (tokens.some(token => token.value === "$connection")) continue;
    const assignments = tokens.flatMap((token, i) => token.value === "$table" && tokens[i + 1]?.value === "=" &&
      ["public", "protected", "private"].includes(tokens[i - 1]?.value ?? "") && tokens[i + 3]?.value === ";" ? [literal(tokens[i + 2])] : []);
    if (assignments.length !== 1 || !assignments[0]) continue;
    const root = model.path.match(/^(.*?)(?:app\/)?Models?\//u)?.[1];
    if (root === undefined) continue;
    const key = root + assignments[0];
    if (unsupported.has(key)) {
      fragment.limitations.push({ filePath: model.path, reason: `Atribut tabel ${assignments[0]} tidak ditampilkan karena ada perubahan migration yang tidak dapat direkonstruksi secara statis.` });
      continue;
    }
    const fields = tables.get(key);
    if (fields?.size) store.dataFields = [...fields.values()].slice(0, 100);
  }
}

function staticModelRoot(tokens: Token[], operationIndex: number, statementStart: number): { reference: string; methods: string[]; start: number; end: number } | null {
  for (let cursor = operationIndex - 1; cursor >= statementStart + 1; cursor--) {
    if (tokens[cursor]?.value !== "::" || tokens[cursor - 1]?.kind !== "identifier") continue;
    const methodIndex = cursor + 1;
    if (tokens[methodIndex]?.kind !== "identifier" || tokens[methodIndex + 1]?.value !== "(") continue;
    const firstClose = matching(tokens, methodIndex + 1);
    if (firstClose < 0) continue;
    let next = firstClose + 1;
    const methods = [tokens[methodIndex]!.value.toLowerCase()];
    if (methodIndex === operationIndex) return { reference: tokens[cursor - 1]!.value, methods, start: tokens[cursor - 1]!.start, end: tokens[cursor - 1]!.end };
    while (next < operationIndex) {
      if (tokens[next]?.value !== "->" || tokens[next + 1]?.kind !== "identifier" || tokens[next + 2]?.value !== "(") break;
      const chainedClose = matching(tokens, next + 2);
      if (chainedClose < 0) break;
      methods.push(tokens[next + 1]!.value.toLowerCase());
      if (next + 1 === operationIndex) return { reference: tokens[cursor - 1]!.value, methods, start: tokens[cursor - 1]!.start, end: tokens[cursor - 1]!.end };
      if (next + 1 > operationIndex) break;
      next = chainedClose + 1;
    }
  }
  return null;
}
function boundModelRoot(tokens: Token[], handler: PhpMethod | undefined, operationIndex: number, path: string, captures?: ReadonlyMap<string, number>): ReturnType<typeof staticModelRoot> {
  const receiver = tokens[operationIndex - 2];
  if (!handler || tokens[operationIndex - 1]?.value !== "->" || receiver?.kind !== "identifier" ||
    !/^\$[a-z_][a-z0-9_]*$/iu.test(receiver.value) || ["->", "?->", "::"].includes(tokens[operationIndex - 3]?.value ?? "")) return null;
  const name = receiver.value.slice(1), snake = name.replace(/[A-Z]/gu, letter => `_${letter.toLowerCase()}`);
  const routeNames = [...path.matchAll(/\{([a-z_][a-z0-9_]*)(?=[:?}])/giu)].map(match => match[1]);
  if (!routeNames.includes(name) && !routeNames.includes(snake)) return null;
  const parameter = handler.parameters.find(tokens => tokens.length === 2 && tokens[0]?.kind === "identifier" && tokens[1]?.value === receiver.value);
  if (!parameter || (captures && !captures.has(receiver.value))) return null;
  // An earlier use as a value could rebind the variable through a PHP reference.
  for (let i = handler.bodyStart; i < operationIndex - 2; i += 1) {
    if (tokens[i]?.kind === "identifier" && tokens[i]?.value === receiver.value && i !== captures?.get(receiver.value) &&
      !["->", "?->"].includes(tokens[i + 1]?.value ?? "")) return null;
  }
  return { reference: parameter[0]!.value, methods: [tokens[operationIndex]!.value.toLowerCase()], start: parameter[0]!.start, end: parameter[1]!.end };
}
function transactionCallback(tokens: Token[], range: TokenRange, namespace: string, imports: Map<string, string>) {
  const at = range.start;
  const facade = tokens[at - 4];
  if (tokens[at]?.value !== "function" || tokens[at + 1]?.value !== "(" || tokens[at + 2]?.value !== ")" ||
    tokens[at - 1]?.value !== "(" || tokens[at - 2]?.value.toLowerCase() !== "transaction" || tokens[at - 3]?.value !== "::" ||
    facade?.kind !== "identifier" || resolvePhpClassRef(facade.value, namespace, imports).toLowerCase() !== "illuminate\\support\\facades\\db") return null;
  let brace = at + 3;
  const captures = new Map<string, number>();
  if (tokens[brace]?.value === "use" && tokens[brace + 1]?.value === "(") {
    const close = matching(tokens, brace + 1);
    if (close < 0 || close >= range.end) return null;
    for (let i = brace + 2; i < close; i += 2) {
      const token = tokens[i]!;
      if (token.kind !== "identifier" || !/^\$[a-z_][a-z0-9_]*$/iu.test(token.value) ||
        (i + 1 < close && tokens[i + 1]?.value !== ",")) return null;
      captures.set(token.value, i);
    }
    brace = close + 1;
  }
  if (tokens[brace]?.value !== "{") return null;
  const body = { start: tokens[at]!.start, end: tokens[range.end]!.end, bodyStart: brace + 1, bodyEnd: range.end, nameStart: facade.start, nameEnd: facade.end };
  const terminal = directMethodReturnEnd(tokens, body);
  const nested = deferredCallableRanges(tokens, body.bodyStart, body.bodyEnd);
  return { body, terminal, nested, captures, evidence: { start: facade.start, end: tokens[at + 2]!.end } };
}
function controllerServiceBindings(tokens: Token[], handler: HandlerInfo, source: string): { owner: PhpClass | null; bindings: Map<string, { reference: string; evidence: Array<{ start: number; end: number }> }>; parameters: Map<string, string> } {
  const owner = phpClasses(source).find(item => handler.start >= item.start && handler.start < item.end) ?? null;
  const bindings = new Map<string, { reference: string; evidence: Array<{ start: number; end: number }> }>(), parameters = new Map<string, string>();
  const constructors = owner?.methods.get("__construct") ?? [];
  if (constructors.length !== 1 || !owner) return { owner, bindings, parameters };
  const constructor = constructors[0]!, imports = routeClassImports(source);
  for (const parameter of constructor.parameters) {
    const variableIndex = parameter.findIndex(token => token.kind === "identifier" && token.value.startsWith("$"));
    if (variableIndex < 0 || parameter.slice(0, variableIndex).some(token => token.value === "|")) continue;
    const variable = parameter[variableIndex]!, typeTokens = parameter.slice(0, variableIndex).filter(token => token.kind === "identifier" && !["public", "protected", "private", "readonly", "static", "final"].includes(token.value.toLowerCase()));
    const type = typeTokens.at(-1)?.value;
    if (!type || ["string", "int", "float", "bool", "array", "iterable", "mixed", "object", "callable", "self", "static", "parent"].includes(type.toLowerCase())) continue;
    const reference = resolvePhpClassRef(type, owner.namespace, imports), parameterEvidence = { start: parameter[0]!.start, end: variable.end };
    parameters.set(variable.value.slice(1), reference);
    const promoted = parameter.slice(0, variableIndex).some(token => ["public", "protected", "private"].includes(token.value.toLowerCase()));
    if (promoted) {
      bindings.set(variable.value.slice(1), { reference, evidence: [parameterEvidence] });
      continue;
    }
    for (let i = constructor.bodyStart; i + 4 < constructor.bodyEnd; i += 1) {
      if (tokens[i]!.value !== "$this" || !["->", "?->"].includes(tokens[i + 1]!.value) || tokens[i + 3]!.value !== "=" || tokens[i + 4]!.value !== variable.value) continue;
      const assignment = { start: tokens[i]!.start, end: tokens[i + 4]!.end };
      bindings.set(tokens[i + 2]!.value, { reference, evidence: [parameterEvidence, assignment] });
    }
  }
  return { owner, bindings, parameters };
}
function findServiceCalls(tokens: Token[], handler: HandlerInfo, controllerSource: string, services: ServiceClass[]): { calls: ServiceCall[]; limitations: string[] } {
  const { owner, bindings, parameters } = controllerServiceBindings(tokens, handler, controllerSource);
  const calls: ServiceCall[] = [], limitations: string[] = [];
  if (!owner) return { calls, limitations };
  const deferredRanges = deferredCallableRanges(tokens, handler.bodyStart, handler.bodyEnd);
  const terminalReturnEnd = directMethodReturnEnd(tokens, handler);
  const imports = routeClassImports(controllerSource);
  const reportUnresolved = (label: string) => limitations.push(`Service call ${label} tidak dapat dihubungkan ke satu method source secara statis.`);
  const add = (start: number, end: number, reference: string, methodName: string, bindingEvidence: Array<{ start: number; end: number }>) => {
    const target = serviceClassFor(reference, services);
    if (!target) { reportUnresolved(`${reference}@${methodName}`); return; }
    const methods = target.classInfo.methods.get(methodName.toLowerCase()) ?? [];
    if (methods.length !== 1 || methods[0]!.visibility === "private" || methods[0]!.visibility === "protected") { reportUnresolved(`${target.classInfo.name}@${methodName}`); return; }
    calls.push({ start, end, target, method: methods[0]!, bindingEvidence });
  };
  for (let i = handler.bodyStart; i + 5 < handler.bodyEnd; i += 1) {
    if (terminalReturnEnd >= 0 && i > terminalReturnEnd) break;
    const deferred = rangeAt(deferredRanges, i);
    if (deferred) {
      if (tokens.slice(deferred.start, deferred.end + 1).some(token => token.value === "->" || token.value === "?->")) limitations.push("Nested closure/function contains object calls; its execution is not expanded into the controller request flow.");
      i = deferred.end; continue;
    }
    if (tokens[i]!.value === "$this" && ["->", "?->"].includes(tokens[i + 1]!.value) && ["->", "?->"].includes(tokens[i + 3]!.value) && tokens[i + 4]!.kind === "identifier" && tokens[i + 5]!.value === "(") {
      const property = tokens[i + 2]!.value, methodName = tokens[i + 4]!.value, callClose = matching(tokens, i + 5);
      const binding = bindings.get(property);
      if (binding) add(tokens[i]!.start, tokens[callClose > 0 ? callClose : i + 5]!.end, binding.reference, methodName, binding.evidence);
      else if (parameters.has(property) || /(?:service|manager|processor|gateway|repository)$/iu.test(property)) reportUnresolved(`$this->${property}->${methodName}`);
    }
  }
  const localAssignments = new Map<string, Array<{ index: number; reference: string | null; start: number; end: number }>>();
  for (let i = handler.bodyStart; i + 3 < handler.bodyEnd; i += 1) {
    if (terminalReturnEnd >= 0 && i > terminalReturnEnd) break;
    const deferred = rangeAt(deferredRanges, i);
    if (deferred) { i = deferred.end; continue; }
    if (tokens[i]!.kind !== "identifier" || !tokens[i]!.value.startsWith("$") || tokens[i + 1]!.value !== "=" || tokens[i + 2]!.value !== "new") continue;
    const type = tokens[i + 3]!;
    if (type.kind !== "identifier" || type.value.startsWith("$")) {
      const list = localAssignments.get(tokens[i]!.value.slice(1)) ?? []; list.push({ index: i, reference: null, start: tokens[i]!.start, end: type.end }); localAssignments.set(tokens[i]!.value.slice(1), list); continue;
    }
    const reference = resolvePhpClassRef(type.value, owner.namespace, imports);
    const list = localAssignments.get(tokens[i]!.value.slice(1)) ?? []; list.push({ index: i, reference, start: tokens[i]!.start, end: type.end }); localAssignments.set(tokens[i]!.value.slice(1), list);
  }
  for (let i = handler.bodyStart; i + 3 < handler.bodyEnd; i += 1) {
    if (terminalReturnEnd >= 0 && i > terminalReturnEnd) break;
    const deferred = rangeAt(deferredRanges, i);
    if (deferred) { i = deferred.end; continue; }
    if (tokens[i]!.kind !== "identifier" || !tokens[i]!.value.startsWith("$") || ["$this", "$request"].includes(tokens[i]!.value) || !["->", "?->"].includes(tokens[i + 1]!.value) || tokens[i + 2]!.kind !== "identifier" || tokens[i + 3]!.value !== "(") continue;
    const variable = tokens[i]!.value.slice(1), candidates = localAssignments.get(variable)?.filter(item => item.index < i) ?? [];
    const latest = candidates.at(-1);
    if (!latest) continue;
    const reassigned = tokens.slice(latest.index + 1, i).some((token, offset, slice) => token.value === `$${variable}` && slice[offset + 1]?.value === "=");
    const methodName = tokens[i + 2]!.value, callClose = matching(tokens, i + 3);
    if (reassigned || !latest.reference) {
      if (!latest.reference || serviceLike(latest.reference)) reportUnresolved(`$${variable}->${methodName}`);
      continue;
    }
    if (serviceClassFor(latest.reference, services) || serviceLike(latest.reference)) add(tokens[i]!.start, tokens[callClose > 0 ? callClose : i + 3]!.end, latest.reference, methodName, [{ start: latest.start, end: latest.end }]);
  }
  if (terminalReturnEnd >= 0 && tokens.slice(terminalReturnEnd + 1, handler.bodyEnd).some((token, index, rest) => token.value === "->" && rest[index + 2]?.value === "(")) {
    limitations.push("Calls after an unconditional method-level return are unreachable and omitted from the request flow.");
  }
  return { calls: [...new Map(calls.map(call => [`${call.start}:${call.target.filePath}:${call.method.nameStart}`, call])).values()], limitations: [...new Set(limitations)] };
}
function literalHttpStatus(tokens: Token[]): Token | null {
  return tokens.length === 1 && tokens[0]!.kind === "number" && /^(?:[1-5]\d\d)$/u.test(tokens[0]!.value) ? tokens[0]! : null;
}
type ResponseDetails = { status: Token; message: string | null; dynamicMessage: boolean };

function hasPhpInterpolation(token: Token, source: string): boolean {
  if (source[token.start] !== '"') return false;
  for (let i = token.start + 1; i < token.end - 1; i += 1) {
    if (source[i] !== "$") continue;
    let slashes = 0;
    for (let cursor = i - 1; cursor > token.start && source[cursor] === "\\"; cursor -= 1) slashes += 1;
    if (slashes % 2 === 1) continue;
    if (/[A-Za-z_{]/u.test(source[i + 1] ?? "")) return true;
  }
  return false;
}

function responsePayloadMessage(tokens: Token[], argument: Token[] | undefined, source: string): { found: boolean; message: string | null; dynamic: boolean } {
  if (!argument || argument[0]?.value !== "[" || argument.at(-1)?.value !== "]") return { found: false, message: null, dynamic: false };
  const values = new Map<string, Token[] | null>();
  for (const part of splitTop(argument, 1, argument.length - 1)) {
    const arrow = part.findIndex(token => token.value === "=>"), key = arrow > 0 ? literalString(part.slice(0, arrow)) : null;
    if (key && ["message", "error"].includes(key.toLowerCase())) values.set(key.toLowerCase(), part.slice(arrow + 1));
  }
  for (const key of ["message", "error"]) {
    const value = values.get(key);
    if (!value) continue;
    if (value.length !== 1 || value[0]!.kind !== "string") return { found: true, message: null, dynamic: true };
    if (hasPhpInterpolation(value[0]!, source)) return { found: true, message: null, dynamic: true };
    const message = value[0]!.value.trim();
    return { found: true, message: message ? [...message][0]!.toLocaleUpperCase("id-ID") + [...message].slice(1).join("").slice(0, 199) : null, dynamic: false };
  }
  return { found: false, message: null, dynamic: false };
}

function explicitResponseDetails(tokens: Token[], returnAt: number, statementEnd: number, source: string): ResponseDetails | null {
  let payload = { found: false, message: null as string | null, dynamic: false };
  for (let i = returnAt + 1; i < statementEnd; i += 1) {
    if (tokens[i + 1]?.value !== "(") continue;
    const call = callArgs(tokens, i + 1); if (!call) continue;
    const method = tokens[i]!.value.toLowerCase();
    let status: Token | null = null;
    if (["json", "response", "jsonresponse", "setstatuscode"].includes(method)) {
      if (["json", "response", "jsonresponse"].includes(method)) {
        const message = responsePayloadMessage(tokens, call.args[0], source);
        if (message.found) payload = message;
      }
      for (const argument of call.args) {
        const named = argument.findIndex((item, index) => item.value.toLowerCase() === "status" && argument[index + 1]?.value === ":");
        if (named >= 0) status = literalHttpStatus(argument.slice(named + 2));
        if (status) break;
      }
      if (!status) {
        const positional = method === "setstatuscode" ? call.args[0] : call.args[1];
        if (positional) status = literalHttpStatus(positional);
      }
    }
    if (status) return { status, message: payload.message, dynamicMessage: payload.dynamic };
    i = call.close;
  }
  return null;
}

function explicitResponseStatus(tokens: Token[], returnAt: number, statementEnd: number): Token | null {
  return explicitResponseDetails(tokens, returnAt, statementEnd, "")?.status ?? null;
}

function conditionPresentation(tokens: Token[], source: string, start: number, end: number): { label: string; detail: string } {
  const conditionTokens = tokens.slice(start, end);
  const words = conditionTokens.map(token => token.value.toLowerCase().replace(/^\$/u, ""));
  const hasAny = (...needles: string[]) => words.some(word => needles.includes(word));
  const detail = source.slice(conditionTokens[0]?.start ?? 0, conditionTokens.at(-1)?.end ?? 0).trim().slice(0, 800);

  if (hasAny("is_admin", "isadmin", "hasrole", "has_role") || (hasAny("role", "permission", "can") && words.includes("admin"))) {
    return { label: "Pemeriksaan izin administrator", detail };
  }
  if (hasAny("role", "permission", "haspermission", "has_permission", "can")) return { label: "Pemeriksaan peran atau izin", detail };
  if (hasAny("user", "auth", "authenticated", "loggedin", "logged_in", "guest")) return { label: "Pemeriksaan autentikasi", detail };
  if (hasAny("request") && hasAny("input", "has", "filled", "validate", "required", "isset", "empty", "exists")) return { label: "Kelengkapan input", detail };
  if (hasAny("today", "yesterday", "wheredate")) return { label: "Pemeriksaan data hari ini", detail };
  if (hasAny("exists", "find", "first", "count", "is_null", "isnull")) return { label: "Pemeriksaan keberadaan data", detail };

  const businessVariable = conditionTokens.find(token => token.kind === "identifier" && token.value.startsWith("$") && !["$this", "$request", "$user", "$next"].includes(token.value.toLowerCase()));
  if (businessVariable) return { label: `Periksa ${humanLabel(businessVariable.value.slice(1))}`, detail };
  return { label: "Pemeriksaan kondisi bisnis", detail };
}

function functionDecisions(
  tokens: Token[], handler: HandlerInfo, source: string, bytes: Uint8Array, file: string,
  technicalNodeIds: string[], componentId: string, featureId: string,
  addNode: (node: SemanticNode) => string, addEdge: (edge: SemanticEdge) => string,
  context: "controller" | "middleware" = "controller",
): { nodeIds: string[]; edgeIds: string[]; branchScopes: Array<{ decisionId: string; start: number; end: number }>; conditionScopes: Array<{ decisionId: string; start: number; end: number; tokenStart: number; tokenEnd: number }>; deferredRanges: TokenRange[] } {
  const nodeIds: string[] = [], edgeIds: string[] = [];
  const branchScopes: Array<{ decisionId: string; start: number; end: number }> = [];
  const conditionScopes: Array<{ decisionId: string; start: number; end: number; tokenStart: number; tokenEnd: number }> = [];
  const deferredRanges = deferredCallableRanges(tokens, handler.bodyStart, handler.bodyEnd);
  const terminalReturnEnd = directMethodReturnEnd(tokens, handler);
  const decisions: Array<{ token: Token; label: string; status: string; detail?: string; conditionStart?: number; conditionClose?: number; branchFrom?: number; branchTo?: number }> = [];
  const outcomes: Array<{ token: Token; end: number; label: string; detail: string }> = [];
  for (let i = handler.bodyStart; i < handler.bodyEnd; i += 1) {
    if (terminalReturnEnd >= 0 && i > terminalReturnEnd) break;
    const deferred = rangeAt(deferredRanges, i);
    if (deferred) { i = deferred.end; continue; }
    const token = tokens[i]!;
    if (token.value === "if" && tokens[i + 1]?.value === "(") {
      const close = matching(tokens, i + 1); if (close > 0) {
        const condition = conditionPresentation(tokens, source, i + 2, close);
        let branchFrom = close + 1, branchTo = close;
        while (branchFrom < handler.bodyEnd && tokens[branchFrom]!.value === ")") branchFrom += 1;
        if (tokens[branchFrom]?.value === "{") { const branchClose = matching(tokens, branchFrom, "{", "}"); if (branchClose > branchFrom) { branchFrom += 1; branchTo = branchClose; } }
        else { branchTo = branchFrom; while (branchTo < handler.bodyEnd && tokens[branchTo]!.value !== ";") branchTo += 1; }
        decisions.push({ token, label: condition.label, detail: condition.detail, status: "guard", conditionStart: i + 2, conditionClose: close, branchFrom, branchTo });
      }
    }
    if (["abort", "abort_if", "abort_unless"].includes(token.value) && tokens[i + 1]?.value === "(") {
      const close = matching(tokens, i + 1);
      const args = close > 0 ? splitTop(tokens, i + 2, close) : [];
      const statusArg = token.value === "abort" ? args[0] : args[1];
      const code = statusArg ? literalHttpStatus(statusArg)?.value : null;
      decisions.push({ token, label: `Permintaan ditolak${code ? ` (HTTP ${code})` : ""}`, status: "abort" });
    }
    if (token.value === "throw" && tokens[i + 1]?.value === "new") decisions.push({ token, label: "Kegagalan melempar exception", status: "exception" });
    if (token.value === "validate" && tokens[i - 1]?.value === "->") decisions.push({ token, label: "Validasi input", status: "validation" });
    if (token.value === "return") {
      const end = statementTerminator(tokens, i + 1, handler.bodyEnd);
      const returnedCallable = end > i && deferredRanges.some(range => range.start > i && range.start < end);
      const response = returnedCallable || end < 0 ? null : explicitResponseDetails(tokens, i, end, source);
      if (response) {
        const label = response.message ?? `Mengembalikan respons HTTP ${response.status.value}`;
        const detail = response.message
          ? `Status HTTP literal ${response.status.value}; pesan/error source literal: ${JSON.stringify(response.message)}.`
          : response.dynamicMessage
            ? `Status HTTP literal ${response.status.value}; pesan/error payload tidak berupa string literal statis sehingga label generik digunakan.`
            : `Status HTTP literal ${response.status.value}.`;
        outcomes.push({ token, end: response.status.end, label, detail });
      }
    }
  }
  const unique = new Map<string, typeof decisions[number]>(); for (const decision of decisions) unique.set(`${decision.token.start}:${decision.label}`, decision);
  for (const decision of unique.values()) {
    const id = semanticId("decision", file, Buffer.byteLength(source.slice(0, decision.token.start), "utf8"), decision.label);
    const decisionEnd = decision.conditionClose === undefined ? decision.token.end : tokens[decision.conditionClose]!.end;
    const reason = decision.status === "guard"
      ? `Percabangan if eksplisit dalam ${context === "middleware" ? "middleware" : "controller"} yang dirujuk route. Kondisi source: ${decision.detail ?? "tidak tersedia"}.`
      : `Pemeriksaan atau hasil kegagalan eksplisit dalam ${context === "middleware" ? "middleware" : "controller"} yang dirujuk route.`;
    const node: SemanticNode = { id, kind: "decision", label: humanLabel(decision.label), featureId, confidence: "proven", reason, evidence: [evidenceSpan(file, bytes, decision.token.start, decisionEnd, "declaration")], technicalNodeIds };
    nodeIds.push(addNode(node));
    if (decision.status === "guard" && decision.conditionStart !== undefined && decision.conditionClose !== undefined) {
      const first = tokens[decision.conditionStart];
      const close = tokens[decision.conditionClose];
      if (first && close) conditionScopes.push({ decisionId: id, start: first.start, end: close.end, tokenStart: decision.conditionStart, tokenEnd: decision.conditionClose });
    }
    if (decision.status === "guard" && decision.branchFrom !== undefined && decision.branchTo !== undefined && decision.conditionClose !== undefined) {
      const first = tokens[decision.branchFrom], last = tokens[decision.branchTo];
      if (first && last) branchScopes.push({
        decisionId: id,
        start: first.start,
        end: last.end,
      });
    }
    edgeIds.push(addEdge({ id: semanticEdgeId(file, Buffer.byteLength(source.slice(0, decision.token.start), "utf8"), `handler-decision:${componentId}:${id}`), source: componentId, target: id, label: decision.status === "guard" ? "memeriksa" : decision.status === "validation" ? "memvalidasi" : "menangani", confidence: "proven", reason: node.reason, evidence: node.evidence }));
  }
  for (const outcome of outcomes) {
    const id = semanticId("outcome", file, Buffer.byteLength(source.slice(0, outcome.token.start), "utf8"), outcome.label);
    const evidence = [evidenceSpan(file, bytes, outcome.token.start, outcome.end, "reference")];
    nodeIds.push(addNode({ id, kind: "outcome", label: outcome.label, featureId, confidence: "proven", reason: `Kode mengembalikan status HTTP yang eksplisit dalam ${context === "middleware" ? "middleware" : "controller"} route. ${outcome.detail}`, evidence, technicalNodeIds }));
    edgeIds.push(addEdge({ id: semanticEdgeId(file, Buffer.byteLength(source.slice(0, outcome.token.start), "utf8"), `handler-outcome:${componentId}:${id}`), source: componentId, target: id, label: "menghasilkan", confidence: "proven", reason: "Return status HTTP literal dalam handler.", evidence }));
    const owner = [...unique.values()].filter(item => item.status === "guard" && item.branchFrom !== undefined && outcome.token.start >= tokens[item.branchFrom]!.start && outcome.token.start <= tokens[item.branchTo!]!.end).sort((a, b) => (a.branchTo ?? 0) - (b.branchTo ?? 0))[0];
    if (owner) {
      const decisionId = semanticId("decision", file, Buffer.byteLength(source.slice(0, owner.token.start), "utf8"), owner.label);
      edgeIds.push(addEdge({ id: semanticEdgeId(file, Buffer.byteLength(source.slice(0, outcome.token.start), "utf8"), `decision-outcome:${decisionId}:${id}`), source: decisionId, target: id, label: "jika kondisi terpenuhi", confidence: "proven", reason: "Return terjadi di dalam cabang if yang terdeteksi secara statis.", evidence: [evidenceSpan(file, bytes, owner.token.start, tokens[owner.conditionClose!]!.end, "reference"), ...evidence] }));
    }
  }
  return { nodeIds: [...new Set(nodeIds)], edgeIds: [...new Set(edgeIds)], branchScopes, conditionScopes, deferredRanges };
}

function middlewareAdminGuardProven(tokens: Token[], method: PhpMethod): boolean {
  for (let i = method.bodyStart; i < method.bodyEnd; i += 1) {
    if (tokens[i]!.value !== "if" || tokens[i + 1]?.value !== "(") continue;
    const conditionEnd = matching(tokens, i + 1);
    if (conditionEnd < 0) continue;
    const condition = tokens.slice(i + 2, conditionEnd).map(token => token.value.toLowerCase());
    const checksIdentity = condition.some(value => value.includes("user"));
    const checksAdmin = condition.some(value => /^(?:is_admin|isadmin|hasrole|role|permission|can)$/u.test(value));
    if (!checksIdentity || !checksAdmin) continue;
    let branchStart = conditionEnd + 1, branchEnd = branchStart;
    if (tokens[branchStart]?.value === "{") {
      const close = matching(tokens, branchStart, "{", "}");
      if (close < 0) continue;
      branchStart += 1; branchEnd = close;
    } else {
      while (branchEnd < method.bodyEnd && tokens[branchEnd]!.value !== ";") branchEnd += 1;
    }
    for (let cursor = branchStart; cursor < branchEnd; cursor += 1) {
      if (tokens[cursor]!.value === "return") {
        let end = cursor + 1; while (end < branchEnd && tokens[end]!.value !== ";") end += 1;
        const status = explicitResponseStatus(tokens, cursor, end);
        if (status && ["401", "403"].includes(status.value)) return true;
      }
      if (["abort", "abort_if", "abort_unless"].includes(tokens[cursor]!.value) && tokens[cursor + 1]?.value === "(") {
        const close = matching(tokens, cursor + 1), args = close > 0 ? splitTop(tokens, cursor + 2, close) : [];
        const statusArg = tokens[cursor]!.value === "abort" ? args[0] : args[1];
        if (statusArg && ["401", "403"].includes(literalHttpStatus(statusArg)?.value ?? "")) return true;
      }
    }
  }
  return false;
}

function nextClosureCalls(tokens: Token[], method: PhpMethod): Array<{ start: number; end: number }> {
  const calls: Array<{ start: number; end: number }> = [];
  let braceDepth = 0, topLevelReturn = false;
  for (let i = method.bodyStart; i < method.bodyEnd; i += 1) {
    const value = tokens[i]!.value;
    if (value === "$next" && braceDepth === 0 && !topLevelReturn && tokens[i + 1]?.value === "(") {
      const call = callArgs(tokens, i + 1);
      if (call && call.args.length === 1) { calls.push({ start: tokens[i]!.start, end: tokens[call.close]!.end }); i = call.close; }
    }
    if (value === "return" && braceDepth === 0 && tokens[i + 1]?.value !== "$next") topLevelReturn = true;
    if (value === "{") braceDepth += 1;
    else if (value === "}") braceDepth = Math.max(0, braceDepth - 1);
  }
  return calls;
}

/** Extract statically declared Laravel API boundaries and source-local controller decisions. */
export function extractLaravel(input: SemanticInput): SemanticFragment {
  const fragment = emptyFragment(); const paths = Object.keys(input.sources).sort();
  const services = buildServiceIndex(paths, input.sources);
  const phpClassIndex = buildPhpClassIndex(paths, input.sources);
  const middlewareAliases = parseMiddlewareAliases(paths, input.sources);
  const routePaths = paths.filter(path => applicationPhpSource(path) && /(?:^|\/)routes\/[^/]+\.php$/u.test(path));
  const routeInfo: RouteInfo[] = [];
  for (const file of routePaths) {
    const bytes = input.sources[file]!, source = new TextDecoder().decode(bytes), tokens = lex(source);
    const routeCountBefore = routeInfo.length;
    parseRouteStatements(tokens, 0, tokens.length, { prefix: "", middleware: [], prefixUnknown: false, middlewareUnknown: false }, routeInfo, fragment.limitations, file, routeClassImports(source));
    if (routeInfo.length > routeCountBefore && /(?:^|\/)routes\/api\.php$/iu.test(file)) fragment.limitations.push({ filePath: file, reason: "Prefix runtime routes/api.php (misalnya /api) dapat ditentukan pada konfigurasi bootstrap Laravel dan tidak disimpulkan dari deklarasi route saja." });
  }
  if (routeInfo.length) fragment.frameworks.push("Laravel API");
  const models = modelIndex(paths, input.sources);
  const ccmNodes = input.ccm.nodes;
  const addNode = (node: SemanticNode) => {
    const existing = fragment.nodes.find(item => item.id === node.id);
    if (!existing) fragment.nodes.push(node);
    else {
      existing.evidence = compactEvidence([...existing.evidence, ...node.evidence]);
      existing.technicalNodeIds = [...new Set([...existing.technicalNodeIds, ...node.technicalNodeIds])].sort();
      if (existing.featureId !== node.featureId) existing.featureId = null;
    }
    return node.id;
  };
  const addEdge = (edge: SemanticEdge) => { if (!fragment.edges.some(item => item.id === edge.id)) fragment.edges.push(edge); return edge.id; };
  const featureMap = new Map<string, { id: string; label: string; routeIds: string[]; entryNodeIds: string[]; nodeIds: string[]; edgeIds: string[]; evidence: ReturnType<typeof evidenceSpan>[] }>();
  for (const route of routeInfo) {
    const routeFile = route.filePath;
    const routeSource = new TextDecoder().decode(input.sources[routeFile]!);
    const routeBytes = input.sources[routeFile]!;
    const featureLabel = humanLabel(route.controller.replace(/Controller$/u, "")) || humanLabel(route.path.split("/").filter(Boolean).at(-1) ?? "API");
    const featureId = semanticId("feature", routeFile, 0, `laravel:${featureLabel.toLowerCase()}`);
    const feature = featureMap.get(featureId) ?? { id: featureId, label: featureLabel, routeIds: [], entryNodeIds: [], nodeIds: [], edgeIds: [], evidence: [] };
    featureMap.set(featureId, feature);
    const routeEvidence = evidenceSpan(routeFile, routeBytes, route.start, route.end, "declaration"); feature.evidence = compactEvidence([...feature.evidence, routeEvidence]);
    const handlerPath = resolveControllerPath(route.controllerRef, routeSource, phpClassIndex);
    if (!handlerPath) fragment.limitations.push({ filePath: routeFile, reason: `Controller ${route.controller} belum dapat diselesaikan ke file source secara unik; isi handler tidak ditampilkan.` });
    const handlerBytes = handlerPath ? input.sources[handlerPath]! : null;
    const handlerSource = handlerBytes ? new TextDecoder().decode(handlerBytes) : "";
    const handlerTokens = handlerBytes ? lex(handlerSource) : [];
    const handlers = handlerBytes ? findHandlers(handlerTokens).get(route.action.toLowerCase()) ?? [] : [];
    const controllerClass = handlerBytes ? phpClassName(handlerSource) : null;
    const sourceName = controllerClass ?? route.controller;
    const matchingCcm = handlerPath ? ccmNodes.filter(node => node.kind === "Class" && node.name.toLowerCase() === sourceName.toLowerCase() && node.filePath === handlerPath) : [];
    const controllerNodeIds = matchingCcm.map(node => node.id);
    const routeId = semanticId("component", routeFile, Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `route:${route.methods.join(",")}:${route.path}:${route.controller}@${route.action}`);
    const auth = route.scope.middlewareUnknown ? undefined : route.scope.middleware.find(item => AUTH_MIDDLEWARE.test(item));
    const admin = !route.scope.middlewareUnknown && route.scope.middleware.some(item => /^admin(?::|$)/iu.test(item));
    const actorLabel = admin ? "Administrator API client" : auth ? "Authenticated API client" : "API client";
    const middlewareAlias = admin ? middlewareAliases.get("admin") : undefined;
    const middlewareSource = middlewareAlias?.classRef ? resolveIndexedClass(middlewareAlias.classRef, phpClassIndex) : null;
    const middlewareMethods = middlewareSource?.classInfo.methods.get("handle") ?? [];
    const adminMethod = middlewareMethods.length === 1 && middlewareMethods[0]!.visibility !== "private" && middlewareMethods[0]!.visibility !== "protected" ? middlewareMethods[0]! : null;
    const adminGuardProven = !!(middlewareSource && adminMethod && middlewareAdminGuardProven(lex(middlewareSource.source), adminMethod));
    if (admin && (!middlewareAlias?.classRef || !middlewareSource || !adminMethod)) {
      fragment.limitations.push({ filePath: routeFile, reason: "Middleware alias admin tidak dapat ditelusuri ke satu class dan method handle source; penjagaan admin ditampilkan sebagai indikasi." });
    } else if (admin && !adminGuardProven) {
      fragment.limitations.push({ filePath: middlewareSource!.filePath, reason: "Middleware admin terhubung ke method handle, tetapi pemeriksaan identitas dan respons penolakan 401/403 tidak terbukti bersama; akses administrator ditandai sebagai indikasi." });
    }
    const actorConfidence = admin ? adminGuardProven ? "proven" : "indicated" : "proven";
    const actorReason = admin
      ? adminGuardProven ? "Alias admin terhubung ke middleware yang memeriksa identitas/izin dan menolak akses dengan status HTTP literal." : "Route memakai alias admin, tetapi pemeriksaan izin belum dibuktikan sepenuhnya pada middleware source."
      : auth ? `Route dilindungi middleware eksplisit ${auth}.` : "Route memiliki deklarasi handler pada permukaan API yang dipindai; middleware tingkat aplikasi tidak disimpulkan.";
    const actorId = addNode({ id: semanticId("actor", routeFile, 0, `${actorLabel}:${route.scope.middleware.join("|")}`), kind: "actor", label: actorLabel, featureId, confidence: actorConfidence, reason: actorReason, evidence: [routeEvidence], technicalNodeIds: [] });
    addNode({ id: routeId, kind: "step", label: `${route.methods.join("/").toUpperCase()} ${route.path}`, featureId, confidence: "proven", reason: "Route mendeklarasikan path, method HTTP, dan action controller secara literal.", evidence: [routeEvidence], technicalNodeIds: [] });
    feature.routeIds.push(routeId); feature.entryNodeIds.push(routeId); feature.nodeIds.push(actorId, routeId);
    addEdge({ id: semanticEdgeId(routeFile, Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `client-route:${actorId}:${routeId}`), source: actorId, target: routeId, label: auth ? "dilindungi oleh" : "menerima permintaan dari", confidence: actorConfidence, reason: actorReason, evidence: [routeEvidence] });
    feature.edgeIds.push(semanticEdgeId(routeFile, Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `client-route:${actorId}:${routeId}`));
    const actionHandler = handlers.length === 1 ? handlers[0]! : null;
    const actionStart = actionHandler?.nameStart ?? route.start, actionEnd = actionHandler?.nameEnd ?? route.end;
    const controllerId = addNode({ id: semanticId("component", handlerPath ?? routeFile, handlerBytes ? Buffer.byteLength(handlerSource.slice(0, actionStart), "utf8") : Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `controller:${route.controller}@${route.action}`), kind: "component", label: `${route.controller}@${route.action}`, featureId, confidence: "proven", reason: "Action controller dirujuk secara literal oleh deklarasi route.", evidence: [handlerBytes && actionHandler ? evidenceSpan(handlerPath!, handlerBytes, actionStart, actionEnd, "declaration") : routeEvidence], technicalNodeIds: controllerNodeIds });
    const routeControllerEdge = semanticEdgeId(routeFile, Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `route-controller:${routeId}:${controllerId}`);
    addEdge({ id: routeControllerEdge, source: routeId, target: controllerId, label: actionHandler ? "menjalankan" : "merujuk action", confidence: actionHandler ? "proven" : "indicated", reason: actionHandler ? "Route menyebut controller dan method yang ditemukan secara unik pada source." : "Route menyebut action secara literal, tetapi controller atau method belum ditemukan secara unik pada source.", evidence: [routeEvidence] });
    feature.nodeIds.push(controllerId); feature.edgeIds.push(routeControllerEdge);
    if (admin) {
      if (middlewareAlias?.classRef && middlewareSource && adminMethod) {
        const aliasBytes = input.sources[middlewareAlias.filePath]!;
        const aliasEvidence = evidenceSpan(middlewareAlias.filePath, aliasBytes, middlewareAlias.start, middlewareAlias.end, "reference");
        const middlewareBytes = middlewareSource.bytes;
        const middlewareTokens = lex(middlewareSource.source);
        const middlewareClassCcmIds = ccmNodes.filter(node => node.kind === "Class" && node.name === middlewareSource.classInfo.name && node.filePath === middlewareSource.filePath).map(node => node.id);
        const middlewareId = addNode({
          id: semanticId("component", middlewareSource.filePath, Buffer.byteLength(middlewareSource.source.slice(0, adminMethod.nameStart), "utf8"), `middleware:${middlewareSource.classInfo.namespace}:${middlewareSource.classInfo.name}@${adminMethod.name}`),
          kind: "component", label: `${middlewareSource.classInfo.name}@${adminMethod.name}`, featureId,
          confidence: adminGuardProven ? "proven" : "indicated",
          reason: adminGuardProven ? "Alias Laravel statis menunjuk method middleware dengan penjagaan administrator eksplisit." : "Alias Laravel statis menunjuk method middleware, tetapi penjagaan administrator belum dibuktikan sepenuhnya.",
          evidence: [aliasEvidence, evidenceSpan(middlewareSource.filePath, middlewareBytes, adminMethod.nameStart, adminMethod.nameEnd, "declaration")],
          technicalNodeIds: middlewareClassCcmIds,
        });
        feature.nodeIds.push(middlewareId);
        const routeMiddlewareEdge = semanticEdgeId(routeFile, Buffer.byteLength(routeSource.slice(0, route.start), "utf8"), `route-middleware:${routeId}:${middlewareId}`);
        addEdge({ id: routeMiddlewareEdge, source: routeId, target: middlewareId, label: "diperiksa oleh", confidence: middlewareAlias && middlewareSource ? "proven" : "indicated", reason: "Route memakai alias middleware admin yang dicari pada konfigurasi Laravel.", evidence: [routeEvidence, aliasEvidence] });
        feature.edgeIds.push(routeMiddlewareEdge);
        const middlewareFlow = functionDecisions(middlewareTokens, adminMethod, middlewareSource.source, middlewareBytes, middlewareSource.filePath, middlewareClassCcmIds, middlewareId, featureId, addNode, addEdge, "middleware");
        feature.nodeIds.push(...middlewareFlow.nodeIds); feature.edgeIds.push(...middlewareFlow.edgeIds);
        const nextCalls = nextClosureCalls(middlewareTokens, adminMethod);
        if (!nextCalls.length) fragment.limitations.push({ filePath: middlewareSource.filePath, reason: "Middleware handle tidak memiliki pemanggilan $next($request) yang dapat dibuktikan; kelanjutan ke controller tidak ditampilkan." });
        for (const nextCall of nextCalls) {
          const nextEvidence = evidenceSpan(middlewareSource.filePath, middlewareBytes, nextCall.start, nextCall.end, "reference");
          const edgeId = semanticEdgeId(middlewareSource.filePath, Buffer.byteLength(middlewareSource.source.slice(0, nextCall.start), "utf8"), `middleware-controller:${middlewareId}:${controllerId}`);
          addEdge({ id: edgeId, source: middlewareId, target: controllerId, label: "meneruskan permintaan ke", confidence: "proven", reason: "Middleware memanggil closure $next dengan satu argumen setelah resolusi alias dan route controller statis.", evidence: [aliasEvidence, nextEvidence, routeEvidence] });
          feature.edgeIds.push(edgeId);
        }
      }
    }
    if (handlerPath && handlerBytes) {
      if (handlers.length !== 1) fragment.limitations.push({ filePath: handlerPath, reason: handlers.length ? `Method ${route.action} memiliki beberapa deklarasi; urutan alur diabaikan.` : `Method ${route.action} tidak ditemukan sebagai method controller statis.` });
      else {
        const handler = handlers[0]!;
        const handlerFlow = functionDecisions(handlerTokens, handler, handlerSource, handlerBytes, handlerPath, controllerNodeIds, controllerId, featureId, addNode, addEdge);
        feature.nodeIds.push(...handlerFlow.nodeIds); feature.edgeIds.push(...handlerFlow.edgeIds);
        if (handlerFlow.deferredRanges.some(range => handlerTokens.slice(range.start, range.end + 1).some(token => ["response", "json", "jsonresponse"].includes(token.value.toLowerCase())))) {
          fragment.limitations.push({ filePath: handlerPath, reason: "Respons/decision yang dideklarasikan di dalam nested callable tidak dianggap sebagai hasil langsung request karena callable tersebut mungkin tertunda." });
        }
        const linkBranchUse = (targetId: string, useStart: number, useEnd: number, useKind: string) => {
          const containing = handlerFlow.branchScopes
            .filter(scope => useStart >= scope.start && useStart <= scope.end)
            .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
          if (!containing) return;
          const evidence = [
            ...(fragment.nodes.find(node => node.id === containing.decisionId)?.evidence ?? []),
            evidenceSpan(handlerPath, handlerBytes, useStart, useEnd, "reference"),
          ];
          const edgeId = semanticEdgeId(handlerPath, Buffer.byteLength(handlerSource.slice(0, useStart), "utf8"), `decision-${useKind}:${containing.decisionId}:${targetId}`);
          addEdge({ id: edgeId, source: containing.decisionId, target: targetId, label: "jika kondisi terpenuhi", confidence: "proven", reason: `Pemakaian ${useKind} berada di dalam branch if yang eksplisit pada source.`, evidence });
          feature.edgeIds.push(edgeId);
        };
        const linkConditionUse = (sourceId: string, useStart: number, useEnd: number, confidence: SemanticEdge["confidence"]) => {
          const containing = handlerFlow.conditionScopes.find(scope => useStart >= scope.start && useStart <= scope.end);
          if (!containing) return;
          const evidence = [
            ...(fragment.nodes.find(node => node.id === containing.decisionId)?.evidence ?? []),
            evidenceSpan(handlerPath, handlerBytes, useStart, useEnd, "reference"),
          ];
          const edgeId = semanticEdgeId(handlerPath, Buffer.byteLength(handlerSource.slice(0, useStart), "utf8"), `condition-data:${sourceId}:${containing.decisionId}`);
          addEdge({ id: edgeId, source: sourceId, target: containing.decisionId, label: "menguji data", confidence,
            reason: "Operasi model berada di dalam ekspresi kondisi if yang sama pada source.", evidence });
          feature.edgeIds.push(edgeId);
        };
        const linkQueryResultUse = (sourceId: string, operationIndex: number, operationEnd: number, confidence: SemanticEdge["confidence"]) => {
          if (handlerTokens[operationIndex]!.value !== "exists" || handlerTokens[operationIndex - 1]?.value !== "->") return;
          const callClose = matching(handlerTokens, operationIndex + 1);
          if (callClose < 0 || handlerTokens[callClose]!.end !== operationEnd) return;
          const assignment = simpleQueryAssignment(handlerTokens, handler, operationIndex);
          if (!assignment || handlerTokens[assignment.startIndex + 2]?.kind !== "identifier" || handlerTokens[assignment.startIndex + 3]?.value !== "::") return;
          const statementHasDeferredCallback = handlerFlow.deferredRanges.some(range => range.start >= assignment.startIndex && range.start <= assignment.endIndex);
          if (statementHasDeferredCallback || callClose !== assignment.endIndex - 1) return;
          for (const scope of handlerFlow.conditionScopes) {
            if (scope.tokenStart <= assignment.endIndex || scope.tokenEnd !== scope.tokenStart + 1 || handlerTokens[scope.tokenStart]?.value !== assignment.name) continue;
            if (!unchangedLocalBeforeCondition(handlerTokens, assignment.name, assignment.endIndex, scope.tokenStart)) continue;
            const decision = fragment.nodes.find(node => node.id === scope.decisionId);
            if (!decision) continue;
            const evidence = [evidenceSpan(handlerPath, handlerBytes, assignment.start, assignment.end, "reference"), ...decision.evidence];
            const edgeId = semanticEdgeId(handlerPath, Buffer.byteLength(handlerSource.slice(0, assignment.start), "utf8"), `query-result:${sourceId}:${scope.decisionId}`);
            addEdge({ id: edgeId, source: sourceId, target: scope.decisionId, label: "hasil query dipakai", confidence,
              reason: "Hasil exists() dari query model disimpan dalam local variable tanpa reassignment, lalu dipakai langsung pada kondisi if.", evidence });
            feature.edgeIds.push(edgeId);
          }
        };
        const knownOperations = new Set(["create", "insert", "upsert", "save", "update", "updateorcreate", "firstorcreate", "delete", "destroy", "first", "find", "findorfail", "firstorfail", "get", "all", "count", "exists", "pluck", "value", "sum", "paginate"]);
        const controllerClassInfo = phpClasses(handlerSource).find(item => handler.start >= item.start && handler.start < item.end);
        const controllerMethod = controllerClassInfo?.methods.get(route.action.toLowerCase())?.find(method => method.start === handler.start);
        const controllerNamespace = controllerClassInfo?.namespace ?? "";
        const controllerImports = routeClassImports(handlerSource);
        const controllerMethodNode = ccmMethodNode(ccmNodes, handlerPath, handlerSource, handler, route.action);
        const serviceResolution = findServiceCalls(handlerTokens, handler, handlerSource, services);
        for (const reason of serviceResolution.limitations) fragment.limitations.push({ filePath: handlerPath, reason });
        const exactServiceCalls = new Map<ServiceCall, CcmEdge>();
        const serviceNodeIds = new Map<ServiceCall, string>();
        for (const call of serviceResolution.calls) {
          const serviceName = call.target.classInfo.name;
          const serviceId = semanticId("component", call.target.filePath, Buffer.byteLength(call.target.source.slice(0, call.method.start), "utf8"), `service:${call.target.classInfo.namespace}:${serviceName}@${call.method.name}`);
          serviceNodeIds.set(call, serviceId);
          const methodStartByte = Buffer.byteLength(call.target.source.slice(0, call.method.start), "utf8"), methodEndByte = Buffer.byteLength(call.target.source.slice(0, call.method.end), "utf8");
          const technicalNodeIds = ccmNodes.filter(node => node.filePath === call.target.filePath && (node.name === serviceName || (node.location !== null && node.location.startByte >= methodStartByte && node.location.endByte <= methodEndByte))).map(node => node.id);
          const declarationEvidence = evidenceSpan(call.target.filePath, call.target.bytes, call.method.nameStart, call.method.nameEnd, "declaration");
          addNode({ id: serviceId, kind: "component", label: `${serviceName}@${call.method.name}`, featureId, confidence: "proven", reason: "Pemanggilan pada dependency controller statis cocok dengan satu method service yang dapat diakses.", evidence: [declarationEvidence], technicalNodeIds });
          const callSiteEvidence = evidenceSpan(handlerPath, handlerBytes, call.start, call.end, "reference");
          const dependencyEvidence = call.bindingEvidence.map(span => evidenceSpan(handlerPath, handlerBytes, span.start, span.end, "reference"));
          const targetMethodNode = ccmMethodNode(ccmNodes, call.target.filePath, call.target.source, call.method, call.method.name);
          const exactCall = exactCcmMethodCall(input.ccm, controllerMethodNode, targetMethodNode, handlerPath, handlerSource, call.start, call.end);
          if (exactCall) exactServiceCalls.set(call, exactCall);
          const edgeId = semanticEdgeId(handlerPath, Buffer.byteLength(handlerSource.slice(0, call.start), "utf8"), `controller-service:${controllerId}:${serviceId}:${call.method.name}`);
          addEdge({ id: edgeId, source: controllerId, target: serviceId, label: "memanggil layanan", confidence: "proven", reason: "Constructor injection atau constructor local dan pemanggilan method service terhubung secara statis.", evidence: [callSiteEvidence, ...dependencyEvidence, declarationEvidence, ...(exactCall?.evidence ?? [])] });
          feature.nodeIds.push(serviceId); feature.edgeIds.push(edgeId);
          linkBranchUse(serviceId, call.start, call.end, "service call");
        }
        for (const [call, exactCall] of exactServiceCalls) {
          const serviceId = serviceNodeIds.get(call)!;
          const serviceTokens = lex(call.target.source), serviceImports = routeClassImports(call.target.source), deferredRanges = deferredCallableRanges(serviceTokens, call.method.bodyStart, call.method.bodyEnd);
          const terminalReturnEnd = directMethodReturnEnd(serviceTokens, call.method);
          const declarationEvidence = evidenceSpan(call.target.filePath, call.target.bytes, call.method.start, call.method.end, "declaration");
          for (let tokenIndex = call.method.bodyStart; tokenIndex < call.method.bodyEnd; tokenIndex += 1) {
            if (terminalReturnEnd >= 0 && tokenIndex > terminalReturnEnd) break;
            const deferred = rangeAt(deferredRanges, tokenIndex);
            if (deferred) { tokenIndex = deferred.end; continue; }
            const token = serviceTokens[tokenIndex]!;
            if (token.kind !== "identifier" || !knownOperations.has(token.value.toLowerCase()) || serviceTokens[tokenIndex + 1]?.value !== "(") continue;
            if (!["::", "->"].includes(serviceTokens[tokenIndex - 1]?.value ?? "")) continue;
            const statementStart = Math.max(call.method.bodyStart, serviceTokens.slice(call.method.bodyStart, tokenIndex).map(item => item.value).lastIndexOf(";") + call.method.bodyStart + 1);
            const root = staticModelRoot(serviceTokens, tokenIndex, statementStart);
            if (!root) continue;
            const resolved = resolvePhpClassRef(root.reference, call.target.classInfo.namespace, serviceImports);
            const modelMatches = models.filter(model => model.fullName.toLowerCase() === resolved.toLowerCase());
            if (modelMatches.length !== 1) {
              const sameShortName = models.find(model => model.name.toLowerCase() === root.reference.replace(/^\\/u, "").split("\\").at(-1)?.toLowerCase());
              if (sameShortName) fragment.limitations.push({ filePath: call.target.filePath, reason: `Service model reference resolves differently from ${sameShortName.fullName}; its store effect is omitted.` });
              continue;
            }
            const model = modelMatches[0]!, modelBytes = input.sources[model.path]!;
            const operationKinds = eloquentCrudOperations(token.value);
            if (!operationKinds.length) continue;
            const overriddenChainMethods = root.methods.filter(method => model.overriddenMethods.has(method));
            if (overriddenChainMethods.length) {
              fragment.limitations.push({ filePath: model.path, reason: `Model ${model.name} overrides ${overriddenChainMethods.join("(), ")}(); framework query-chain behavior is not assumed, so this call has no proven data-operation classification.` });
              continue;
            }
            const storeId = semanticId("store", model.path, 0, `eloquent:${model.name}`);
            const storeConfidence = model.eloquent ? "proven" : "indicated";
            addNode({ id: storeId, kind: "store", label: humanLabel(model.name), featureId, confidence: storeConfidence,
              reason: model.eloquent ? "Service method memanggil operasi Eloquent pada model yang dideklarasikan." : "Service method memanggil operasi pada model statis, tetapi inheritance Eloquent tidak terbukti langsung.",
              evidence: [evidenceSpan(call.target.filePath, call.target.bytes, root.start, root.end, "reference"), evidenceSpan(model.path, modelBytes, model.start, model.end, "declaration")],
              technicalNodeIds: ccmNodes.filter(node => node.kind === "Class" && node.name === model.name && node.filePath === model.path).map(node => node.id) });
            const operationEvidence = evidenceSpan(call.target.filePath, call.target.bytes, token.start, serviceTokens[tokenIndex + 1]!.end, "reference");
            for (const operation of operationKinds) {
              const edgeId = semanticEdgeId(call.target.filePath, Buffer.byteLength(call.target.source.slice(0, token.start), "utf8"), `store:${serviceId}:${storeId}:${operation}`);
              addEdge({ id: edgeId, source: serviceId, target: storeId, label: eloquentCrudLabel(operation), confidence: storeConfidence, dataOperation: operation,
                reason: `Method service yang dipanggil controller menjalankan ${operation} melalui chain query Eloquent statis pada store ini.`,
                evidence: [declarationEvidence, evidenceSpan(call.target.filePath, call.target.bytes, root.start, root.end, "reference"), operationEvidence, ...exactCall.evidence] });
              feature.nodeIds.push(serviceId, storeId); feature.edgeIds.push(edgeId);
            }
          }
        }
        const terminalReturnEnd = directMethodReturnEnd(handlerTokens, handler);
        const transactions = new Map(handlerFlow.deferredRanges.flatMap(range => {
          const context = transactionCallback(handlerTokens, range, controllerNamespace, controllerImports);
          return context ? [[range.start, context] as const] : [];
        }));
        for (let tokenIndex = handler.bodyStart; tokenIndex < handler.bodyEnd; tokenIndex += 1) {
          if (terminalReturnEnd >= 0 && tokenIndex > terminalReturnEnd) {
            if (["::", "->"].includes(handlerTokens[tokenIndex - 1]?.value ?? "") && knownOperations.has(handlerTokens[tokenIndex]!.value.toLowerCase())) fragment.limitations.push({ filePath: handlerPath, reason: "ORM call setelah unconditional method-level return tidak dapat dijalankan dan dihilangkan dari alur request." });
            break;
          }
          const deferred = rangeAt(handlerFlow.deferredRanges, tokenIndex);
          const transaction = deferred && transactions.get(deferred.start);
          if (deferred && !transaction) {
            if (handlerTokens.slice(deferred.start, deferred.end + 1).some((candidate, index, slice) => knownOperations.has(candidate.value.toLowerCase()) && ["::", "->"].includes(slice[index - 1]?.value ?? ""))) {
              fragment.limitations.push({ filePath: handlerPath, reason: "ORM call di dalam nested closure/function tidak diperluas menjadi alur request karena callback tersebut mungkin tertunda." });
            }
            tokenIndex = deferred.end; continue;
          }
          if (transaction) {
            if (tokenIndex < transaction.body.bodyStart || tokenIndex >= transaction.body.bodyEnd ||
              (transaction.terminal >= 0 && tokenIndex > transaction.terminal)) continue;
            const nested = rangeAt(transaction.nested, tokenIndex);
            if (nested) { tokenIndex = nested.end; continue; }
          }
          const tokenNode = handlerTokens[tokenIndex]!;
          if (tokenNode.kind !== "identifier" || !knownOperations.has(tokenNode.value.toLowerCase()) || handlerTokens[tokenIndex + 1]?.value !== "(") continue;
          if (!["::", "->"].includes(handlerTokens[tokenIndex - 1]?.value ?? "")) continue;
          const bodyStart = transaction?.body.bodyStart ?? handler.bodyStart;
          const statementStart = Math.max(bodyStart, handlerTokens.slice(bodyStart, tokenIndex).map(t => t.value).lastIndexOf(";") + bodyStart + 1);
          const root = staticModelRoot(handlerTokens, tokenIndex, statementStart) ?? boundModelRoot(handlerTokens, controllerMethod, tokenIndex, route.path, transaction?.captures);
          if (!root) continue;
          const resolvedCandidate = resolvePhpClassRef(root.reference, controllerNamespace, controllerImports);
          const modelMatches = models.filter(model => model.fullName.toLowerCase() === resolvedCandidate.toLowerCase());
          if (modelMatches.length !== 1) {
            const sameShortName = models.find(model => model.name.toLowerCase() === root.reference.replace(/^\\/u, "").split("\\").at(-1)?.toLowerCase());
            if (sameShortName) fragment.limitations.push({ filePath: handlerPath, reason: `Static model reference ${root.reference} resolves differently from ${sameShortName.fullName}; its store effect is omitted.` });
            continue;
          }
          const modelDeclaration = modelMatches[0]!;
          const operationKinds = eloquentCrudOperations(tokenNode.value);
          if (!operationKinds.length) continue;
          const overriddenChainMethods = root.methods.filter(method => modelDeclaration.overriddenMethods.has(method));
          if (overriddenChainMethods.length) {
            fragment.limitations.push({ filePath: modelDeclaration.path, reason: `Model ${modelDeclaration.name} overrides ${overriddenChainMethods.join("(), ")}(); framework query-chain behavior is not assumed, so this call has no proven data-operation classification.` });
            continue;
          }
          const modelName = modelDeclaration.name, modelPath = modelDeclaration.path;
          const modelBytes = input.sources[modelPath]!;
          const storeId = semanticId("store", modelPath, 0, `eloquent:${modelName}`);
          const confidence = modelDeclaration?.eloquent ? "proven" : "indicated";
          if (!modelDeclaration.eloquent) fragment.limitations.push({ filePath: modelPath, reason: `Model ${modelName} tidak terbukti mewarisi Eloquent secara langsung; hubungan CRUD hanya ditandai sebagai indikasi.` });
          const rootEvidence = evidenceSpan(handlerPath, handlerBytes, root.start, root.end, "reference");
          const modelEvidence = evidenceSpan(modelPath, modelBytes, modelDeclaration.start, modelDeclaration.end, "declaration");
          addNode({ id: storeId, kind: "store", label: humanLabel(modelName), featureId, confidence,
            reason: modelDeclaration.eloquent ? "Pemanggilan model terhubung ke deklarasi model Eloquent." : "Pemanggilan model ditemukan, tetapi inheritance Eloquent belum terbukti.",
            evidence: [rootEvidence, modelEvidence], technicalNodeIds: ccmNodes.filter(node => node.kind === "Class" && node.name === modelName && node.filePath === modelPath).map(node => node.id) });
          const operationEvidence = evidenceSpan(handlerPath, handlerBytes, tokenNode.start, handlerTokens[tokenIndex + 1]!.end, "reference");
          const transactionEvidence = transaction ? [evidenceSpan(handlerPath, handlerBytes, transaction.evidence.start, transaction.evidence.end, "reference")] : [];
          for (const operation of operationKinds) {
            const edgeId = semanticEdgeId(handlerPath, Buffer.byteLength(handlerSource.slice(0, tokenNode.start), "utf8"), `store:${controllerId}:${storeId}:${operation}`);
            addEdge({ id: edgeId, source: controllerId, target: storeId, label: eloquentCrudLabel(operation), confidence, dataOperation: operation,
              reason: `Method controller yang terhubung dengan route memanggil operasi Eloquent ${operation} pada model yang dapat diidentifikasi.`, evidence: [rootEvidence, modelEvidence, operationEvidence, ...transactionEvidence] });
            feature.nodeIds.push(storeId); feature.edgeIds.push(edgeId);
          }
          linkBranchUse(storeId, tokenNode.start, handlerTokens[tokenIndex + 1]!.end, "model operation");
          linkConditionUse(storeId, tokenNode.start, handlerTokens[tokenIndex + 1]!.end, confidence);
          const callClose = matching(handlerTokens, tokenIndex + 1);
          if (callClose > 0) linkQueryResultUse(storeId, tokenIndex, handlerTokens[callClose]!.end, confidence);
        }
      }
    }
  }
  for (const feature of featureMap.values()) {
    const uniqueNodes = [...new Set(feature.nodeIds)]; const uniqueEdges = [...new Set(feature.edgeIds)];
    const linkedEdges = fragment.edges.filter(edge => uniqueNodes.includes(edge.source) && uniqueNodes.includes(edge.target)).map(edge => edge.id);
    fragment.features.push({ id: feature.id, label: feature.label, entryNodeIds: [...new Set(feature.entryNodeIds)], nodeIds: uniqueNodes, edgeIds: [...new Set([...uniqueEdges, ...linkedEdges])], evidence: feature.evidence });
    ensureFeatureNode(fragment, feature.id, feature.label, feature.evidence, "proven", "Fitur diturunkan dari controller yang dirujuk route literal dan evidence route yang cocok.");
  }
  addEloquentModelRelations(fragment, input, models);
  addLaravelMigrationFields(fragment, input, models, paths);
  fragment.nodes = [...new Map(fragment.nodes.map(node => [node.id, node])).values()].sort((a, b) => a.id.localeCompare(b.id));
  fragment.edges = [...new Map(fragment.edges.map(edge => [edge.id, edge])).values()].sort((a, b) => a.id.localeCompare(b.id));
  fragment.features.sort((a, b) => a.id.localeCompare(b.id));
  fragment.limitations = [...new Map(fragment.limitations.map(item => [`${item.filePath}:${item.reason}`, item])).values()];
  return fragment;
}
