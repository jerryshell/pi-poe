/**
 * Pi 运行时注入的模块，本地没有类型包，这里给出最小可用声明。
 * 真实类型以 Pi 文档与源码为准；只覆盖本项目用到的表面。
 */

declare module "typebox" {
  export const Type: any;
  export type Static<T> = any;
  export type TSchema = any;
}

declare module "@earendil-works/pi-ai" {
  export function StringEnum<T extends readonly string[]>(values: T, options?: any): any;
}

declare module "@earendil-works/pi-coding-agent" {
  export interface ToolResult {
    content?: Array<{ type: string; text?: string }>;
    details?: unknown;
    isError?: boolean;
    terminate?: boolean;
  }

  /** ctx.executeTool 返回的嵌套调用结果：正文在 result 里，失败标记在外层。 */
  export interface ToolCallOutcome {
    toolCall?: unknown;
    result: ToolResult;
    isError?: boolean;
    durationMs?: number;
  }

  export interface ExtensionContext {
    cwd: string;
    ui: {
      notify(message: string, level?: "info" | "warning" | "error"): void;
      setStatus(id: string, text: string): void;
    };
    executeTool(
      name: string,
      args: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ): Promise<ToolCallOutcome>;
    tools: string[];
  }

  export type ExtensionCommandContext = ExtensionContext;

  export interface ToolDefinition {
    name: string;
    label?: string;
    description?: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters?: unknown;
    execute: (
      toolCallId: string,
      params: any,
      signal: any,
      onUpdate: any,
      ctx: ExtensionContext,
    ) => Promise<ToolResult> | ToolResult;
  }

  export interface ExtensionAPI {
    on(event: string, handler: (event: any, ctx: ExtensionContext) => any): void;
    registerTool(definition: ToolDefinition): void;
    registerCommand(
      name: string,
      definition: { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => any },
    ): void;
  }
}
