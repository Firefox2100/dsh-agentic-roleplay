import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../../src/client')

const sourcesOf = (directory: string): string[] => readdirSync(directory).flatMap((entry) => {
  const path = join(directory, entry)
  if (statSync(path).isDirectory()) return sourcesOf(path)
  return /\.tsx?$/.test(entry) && !entry.endsWith('.d.ts') ? [path] : []
})

const isHookCall = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z0-9]/.test(node.expression.text)

const hasReturn = (node: ts.Node): boolean => {
  if (ts.isReturnStatement(node)) return true
  if (ts.isFunctionLike(node)) return false
  return ts.forEachChild(node, child => (hasReturn(child) ? true : undefined)) === true
}

const hookCallsIn = (node: ts.Node): ts.CallExpression[] => {
  const found: ts.CallExpression[] = []
  const visit = (current: ts.Node): void => {
    if (isHookCall(current)) found.push(current)
    if (!ts.isFunctionLike(current) || current === node) ts.forEachChild(current, visit)
  }
  visit(node)
  return found
}

/** Hooks that run only on some renders: after an early return, or under a condition, loop or catch of the same function. */
export function conditionalHooks(source: ts.SourceFile): string[] {
  const problems: string[] = []
  const where = (node: ts.Node): string => `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  const check = (body: ts.Block): void => {
    let returned: ts.Node | undefined
    for (const statement of body.statements) {
      for (const call of hookCallsIn(statement)) {
        if (returned !== undefined) problems.push(`${where(call)}: ${call.expression.getText()} runs after the early return on line ${source.getLineAndCharacterOfPosition(returned.getStart()).line + 1}`)
      }
      if (returned === undefined && (ts.isIfStatement(statement) || ts.isSwitchStatement(statement)) && hasReturn(statement)) returned = statement
      if (returned === undefined && ts.isReturnStatement(statement)) returned = statement
    }
    const inner = (node: ts.Node, conditional: boolean): void => {
      if (isHookCall(node) && conditional) problems.push(`${where(node)}: ${node.expression.getText()} is called conditionally`)
      if (ts.isFunctionLike(node) && node !== body.parent) return
      const nested = conditional || ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isCatchClause(node) || (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
      if (ts.isBinaryExpression(node) && nested) {
        inner(node.left, conditional)
        inner(node.right, true)
        return
      }
      if (ts.isIfStatement(node)) { inner(node.expression, conditional); inner(node.thenStatement, true); if (node.elseStatement !== undefined) inner(node.elseStatement, true); return }
      if (ts.isConditionalExpression(node)) { inner(node.condition, conditional); inner(node.whenTrue, true); inner(node.whenFalse, true); return }
      ts.forEachChild(node, child => { inner(child, nested) })
    }
    inner(body, false)
  }
  const visit = (node: ts.Node): void => {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body !== undefined && ts.isBlock(node.body) && hookCallsIn(node.body).length > 0) {
      const name = ts.isFunctionDeclaration(node) ? node.name?.text : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) ? node.parent.name.text : undefined
      if (name !== undefined && /^(use[A-Z0-9]|[A-Z])/.test(name)) check(node.body)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return problems
}

describe('hooks in client components', () => {
  it('finds a hook that follows an early return or sits under a condition', () => {
    const file = ts.createSourceFile('x.tsx', `
      export function Bad({ a }) { const x = useA(); if (!a) return null; const y = useB(); return y }
      export function Worse({ a }) { if (a) { useC() } return null }
      export const Fine = ({ a }) => { const x = useA(); const y = useMemo(() => a, [a]); return a ? x : y }
    `, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    expect(conditionalHooks(file)).toEqual([
      expect.stringContaining('useB runs after the early return'),
      expect.stringContaining('useC is called conditionally'),
    ])
  })

  it('has none in the client code', () => {
    const files = sourcesOf(ROOT)
    expect(files.length).toBeGreaterThan(100)
    const problems = files.flatMap((path) => {
      const source = ts.createSourceFile(relative(ROOT, path), readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
      return conditionalHooks(source)
    })
    expect(problems).toEqual([])
  })
})
