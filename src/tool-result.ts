/**
 * 读取 `ctx.executeTool()` 的返回值。
 *
 * Pi 给的是嵌套调用结果包装 `{ result, isError }`，正文在 `result.content` 里；
 * 直接读顶层 `content` 会一直拿到空串，表现为「PoB 没有返回 Life」这类误报。
 * 直接调用工具的路径（例如测试）没有这层包装，两种形状都要接受。
 */

interface ContentBlock {
  type?: string;
  text?: string;
}

interface ToolResultLike {
  content?: ContentBlock[];
  isError?: boolean;
}

interface ToolOutcomeLike extends ToolResultLike {
  result?: ToolResultLike;
}

interface ToolOutcomeText {
  text: string;
  failed: boolean;
}

export function readToolOutcome(outcome: ToolOutcomeLike | undefined): ToolOutcomeText {
  const result = outcome?.result ?? outcome;
  const text = (result?.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();
  return { text, failed: Boolean(outcome?.isError ?? result?.isError) };
}
