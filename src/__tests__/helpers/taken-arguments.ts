/** Reads from the source which arguments each action of each tool uses, on any of its branches */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const TOOLS = path.resolve(import.meta.dirname, '../../tools');

/** Every node, but of an `if` on the action only the branch for this action when one is given */
function visit(node: ts.Node, see: (node: ts.Node) => void, action?: string): void {
  const test =
    ts.isIfStatement(node) && /^args\.action === '(\w+)'$/.exec(node.expression.getText());
  if (test && action && ts.isIfStatement(node)) {
    const branch = test[1] === action ? node.thenStatement : node.elseStatement;
    if (branch) visit(branch, see, action);
    return;
  }
  see(node);
  node.forEachChild(child => visit(child, see, action));
}

/** The names read from `args` inside the node */
function namesRead(node: ts.Node, helpers: Map<string, string[]>, action?: string): string[] {
  const names = new Set<string>();
  const see = (found: ts.Node) => {
    if (!ts.isIdentifier(found) || found.text !== 'args') return;
    const user = found.parent;
    if (ts.isPropertyAccessExpression(user) && user.expression === found) {
      names.add(user.name.text);
    } else if (ts.isVariableDeclaration(user) && ts.isObjectBindingPattern(user.name)) {
      for (const element of user.name.elements) {
        if (element.dotDotDotToken) throw new Error(`the rest of the arguments is taken`);
        names.add((element.propertyName ?? element.name).getText());
      }
    } else if (ts.isCallExpression(user) && helpers.has(user.expression.getText())) {
      helpers.get(user.expression.getText())?.forEach(name => names.add(name));
    } else if (!ts.isParameter(user) && !ts.isPropertyAccessExpression(user)) {
      // A new way to pass the arguments on: teach it here, or its reads are missed
      throw new Error(`cannot follow ${user.getText()} in ${node.getSourceFile().fileName}`);
    }
  };
  visit(node, see, action);
  names.delete('action');
  return [...names].sort();
}

export function takenInSource(): Record<string, Record<string, string[]>> {
  const taken: Record<string, Record<string, string[]>> = {};
  for (const file of readdirSync(TOOLS).filter(name => name.endsWith('.ts'))) {
    const text = readFileSync(path.join(TOOLS, file), 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    // Its own test covers this one: the page and the size of a page
    const helpers = new Map([['buildPaginationParams', ['page', 'limit']]]);
    let tool = '';
    visit(source, node => {
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isArrowFunction(node.initializer)
      ) {
        const [first] = node.initializer.parameters;
        if (first?.name.getText() === 'args')
          helpers.set(node.name.getText(), namesRead(node.initializer, helpers));
      }
      if (
        ts.isStringLiteral(node) &&
        /^factorial_\w+$/.test(node.text) &&
        ts.isCallExpression(node.parent)
      )
        tool = node.text;
      if (!ts.isSwitchStatement(node) || node.expression.getText() !== 'args.action') return;
      // A read around the switch belongs to every action, and the table cannot say so
      let around: ts.Node = node;
      while (!ts.isArrowFunction(around)) around = around.parent;
      const outside: string[] = [];
      const seeOutside = (found: ts.Node): void => {
        if (found === node) return;
        if (ts.isIdentifier(found) && found.text === 'args' && !ts.isParameter(found.parent))
          outside.push(found.parent.getText());
        found.forEachChild(seeOutside);
      };
      seeOutside(around);
      if (outside.length > 0)
        throw new Error(`${tool} reads outside the switch: ${outside.join()}`);
      const actions: Record<string, string[]> = {};
      // Cases without a body share the next one
      let waiting: string[] = [];
      for (const clause of node.caseBlock.clauses) {
        if (!ts.isCaseClause(clause)) throw new Error(`${tool} has a default case`);
        waiting.push((clause.expression as ts.StringLiteral).text);
        if (clause.statements.length === 0) continue;
        for (const action of waiting) actions[action] = namesRead(clause, helpers, action);
        waiting = [];
      }
      taken[tool] = actions;
    });
  }
  return taken;
}
