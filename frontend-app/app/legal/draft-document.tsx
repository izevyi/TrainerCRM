import { notFound } from "next/navigation";
import { LEGAL_DRAFT_TEXTS } from "../../lib/registration/legal-draft-texts";
import { LEGAL_VERSIONS } from "../../lib/registration/legal-versions";
import { legalInlineParts, parseLegalMarkdown, type LegalBlock } from "./legal-markdown";

function Inline({ text }: { text: string }) {
  return <>{legalInlineParts(text).map((part, i) => part.bold ? <strong key={i}>{part.text}</strong> : part.text)}</>;
}

function LegalTable({ headers, rows }: Extract<LegalBlock, { type: "table" }>) {
  return <>
    <div className="hidden overflow-x-auto rounded-lg border border-zinc-300 md:block">
      <table className="w-full table-fixed border-collapse text-left text-sm">
        <thead className="bg-zinc-100"><tr>{headers.map((header, i) => <th key={i} scope="col" className="border-b border-r border-zinc-300 p-3 align-top break-words last:border-r-0"><Inline text={header} /></th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i} className="even:bg-zinc-50">{row.map((cell, j) => <td key={j} className="border-b border-r border-zinc-200 p-3 align-top break-words last:border-r-0"><Inline text={cell} /></td>)}</tr>)}</tbody>
      </table>
    </div>
    <div className="space-y-3 md:hidden">
      {rows.map((row, i) => <dl key={i} className="space-y-3 rounded-lg border border-zinc-300 bg-white p-4">
        {row.map((cell, j) => <div key={j} className="space-y-1">
          <dt className="font-semibold text-zinc-700"><Inline text={headers[j]} /></dt>
          <dd className="break-words"><Inline text={cell} /></dd>
        </div>)}
      </dl>)}
    </div>
  </>;
}

export function DraftDocument({ kind }: { kind: keyof typeof LEGAL_DRAFT_TEXTS }) {
  if (process.env.NODE_ENV === "production") notFound();
  return <main className="mx-auto w-full min-w-0 max-w-5xl px-5 py-8 sm:px-8 sm:py-10">
    <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Черновик. Только для локальной проверки. Не утверждён.</p>
    <p className="mb-5 text-sm text-zinc-600">Чтобы продолжить регистрацию, вернитесь на исходную вкладку браузера. Не обновляйте её, чтобы сохранить введённые данные.</p>
    <article className="space-y-4 text-base leading-relaxed text-zinc-900">
      {parseLegalMarkdown(LEGAL_DRAFT_TEXTS[kind]).map((block, index) => {
        if (block.type === "table") return <LegalTable key={index} {...block} />;
        if (block.type === "h1") return <h1 key={index} className="break-words text-2xl font-semibold sm:text-3xl"><Inline text={block.text} /></h1>;
        if (block.type === "h2") return <h2 key={index} className="pt-4 text-lg font-semibold sm:text-xl"><Inline text={block.text} /></h2>;
        return <p key={index} className="whitespace-pre-wrap break-words"><Inline text={block.text} /></p>;
      })}
    </article>
    <details className="mt-8 text-xs text-zinc-600">
      <summary className="cursor-pointer">Техническая версия черновика</summary>
      <p className="mt-2 break-all">{LEGAL_VERSIONS[kind]}</p>
    </details>
  </main>;
}
