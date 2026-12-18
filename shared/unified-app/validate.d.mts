export function validateApp(app: unknown): {
  capabilities: string[];
  components: {type: string}[];
};
export function validateRuntime(app: unknown, target: string, runtimeVersion: string): void;
