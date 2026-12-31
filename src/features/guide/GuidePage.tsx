import { useEffect } from "react";
import { WEB_APP_PATH } from "../../routes";
import { GUIDES, type Guide } from "./guides";
import "./guide.css";

const displayDate = (value: string) => value.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");

/** Japanese-only articles, prerendered for search engines. */
export function GuidePage({ guide }: { guide: Guide }) {
  useEffect(() => {
    document.documentElement.classList.add("piiin-guide-document");
    document.body.classList.add("piiin-guide-document");
    return () => {
      document.documentElement.classList.remove("piiin-guide-document");
      document.body.classList.remove("piiin-guide-document");
    };
  }, []);
  return (
    <div className="piiin-guide" lang="ja">
      <header className="piiin-guide-header"><a href="/">PiiiN</a><a href={WEB_APP_PATH}>WEBで体験する</a></header>
      <main>
        <article>
          <h1>{guide.title}</h1>
          <p className="piiin-guide-date">更新日：<time dateTime={guide.updated}>{displayDate(guide.updated)}</time></p>
          {guide.lead.map(text => <p key={text}>{text}</p>)}
          {guide.sections.map(section => {
            const List = section.ordered ? "ol" : "ul";
            return (
              <section key={section.heading}>
                <h2>{section.heading}</h2>
                {section.paragraphs?.map(text => <p key={text}>{text}</p>)}
                {section.list && <List>{section.list.map(item => <li key={item}>{item}</li>)}</List>}
              </section>
            );
          })}
          <section>
            <h2>よくある質問</h2>
            {guide.faq.map(item => <div key={item.question}><h3>{item.question}</h3><p>{item.answer}</p></div>)}
          </section>
          <aside className="piiin-guide-cta" aria-label="PiiiNを試す">
            <p>登録不要・無料。いつもの作業をしながら試せます。</p>
            <div><a href={WEB_APP_PATH}>WEBで体験する</a><a href="/">PiiiNについて見る</a></div>
          </aside>
          {guide.sources.length > 0 && <section className="piiin-guide-sources">
            <h2>参考資料</h2>
            <ul>{guide.sources.map(source => <li key={source.url}><a href={source.url}>{source.label}</a></li>)}</ul>
          </section>}
        </article>
      </main>
      <footer>
        <nav aria-label="関連ページ">
          {GUIDES.filter(item => item.path !== guide.path).map(item => <a key={item.path} href={item.path}>{item.linkLabel}</a>)}
          <a href="/privacy">プライバシーポリシー</a>
          <a href="/support">サポート</a>
        </nav>
      </footer>
    </div>
  );
}
