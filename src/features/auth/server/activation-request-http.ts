import { createCodeRequestHandler, type CodeRequestDependencies } from "./code-request";

export function createActivationRequestHandler(dependencies: CodeRequestDependencies) {
  return createCodeRequestHandler(dependencies, "activation");
}
