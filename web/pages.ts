import { GUIDES } from "../src/features/guide/guides";

export const SITE_ORIGIN = "https://www.piiin.app";
export type WebPage = {
  path: string;
  title: string;
  description: string;
  /** Prerendered pages are indexable. Every other page is an application shell. */
  prerender: boolean;
  documentClass?: string;
  updated?: string;
};

const shell = (path: string, title: string): WebPage => ({ path, title: `${title} | PiiiN`, description: "", prerender: false });

/** Every address served as HTML. Anything missing here returns the 404 page in production. */
export const WEB_PAGES: WebPage[] = [
  {
    path: "/",
    title: "姿勢改善アプリ PiiiN（ピーン）｜猫背に気づいて、手軽に習慣化",
    description: "PiiiN（ピーン）は、猫背が気になるデスクワーカーのための無料の姿勢改善アプリ。カメラが姿勢の崩れに気づき、キャラクターがお知らせします。登録不要、ブラウザーで手軽に始められ、カード集めで姿勢を意識する習慣づくりを応援します。",
    prerender: true,
    documentClass: "lp-document",
  },
  ...GUIDES.map(guide => ({ path: guide.path, title: `${guide.title} | PiiiN`, description: guide.description, prerender: true, documentClass: "piiin-guide-document", updated: guide.updated })),
  {
    path: "/privacy",
    title: "プライバシーポリシー | PiiiN",
    description: "姿勢改善アプリPiiiNのプライバシーポリシー。カメラ映像の扱い、端末に保存する情報、任意のログインと分析への参加について説明します。",
    prerender: true,
    documentClass: "piiin-legal-document",
  },
  {
    path: "/support",
    title: "サポート | PiiiN",
    description: "姿勢改善アプリPiiiNのサポート。姿勢が正しく判定されないとき、カメラを使えないとき、動画の保存と削除、お問い合わせ先をご案内します。",
    prerender: true,
    documentClass: "piiin-legal-document",
  },
  shell("/app", "WEB版"),
  shell("/login", "ログイン"),
  shell("/signup", "新規登録"),
  shell("/forgot-password", "パスワードの再設定"),
  shell("/reset-password", "パスワードの再設定"),
  shell("/account/native", "アプリとの連携"),
  shell("/dev/login", "開発者ログイン"),
  shell("/dev/model", "姿勢モデルラボ"),
  shell("/dev/anago", "モーションプレビュー"),
];

const application = {
  "@type": "SoftwareApplication",
  "@id": `${SITE_ORIGIN}/#app`,
  name: "PiiiN",
  alternateName: "ピーン",
  url: `${SITE_ORIGIN}/`,
  description: WEB_PAGES[0].description,
  applicationCategory: "HealthApplication",
  operatingSystem: "macOS, Web",
  inLanguage: ["ja", "ko", "en"],
  image: `${SITE_ORIGIN}/ogp.png`,
  offers: { "@type": "Offer", price: "0", priceCurrency: "JPY" },
};

/** Describes only what the page itself shows; no ratings or outcome claims. */
export function structuredData(path: string): object | null {
  if (path === "/") return {
    "@context": "https://schema.org",
    "@graph": [{ "@type": "WebSite", "@id": `${SITE_ORIGIN}/#website`, name: "PiiiN", alternateName: "ピーン", url: `${SITE_ORIGIN}/`, inLanguage: "ja" }, application],
  };
  const guide = GUIDES.find(item => item.path === path);
  if (!guide) return null;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article", headline: guide.title, description: guide.description, inLanguage: "ja",
        datePublished: guide.published, dateModified: guide.updated, image: `${SITE_ORIGIN}/ogp.png`,
        mainEntityOfPage: SITE_ORIGIN + path,
        author: { "@type": "Organization", name: "PiiiN", url: `${SITE_ORIGIN}/` },
        publisher: { "@type": "Organization", name: "PiiiN", url: `${SITE_ORIGIN}/` },
      },
      {
        "@type": "FAQPage", inLanguage: "ja",
        mainEntity: guide.faq.map(item => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } })),
      },
      {
        "@type": "BreadcrumbList", itemListElement: [
          { "@type": "ListItem", position: 1, name: "PiiiN", item: `${SITE_ORIGIN}/` },
          { "@type": "ListItem", position: 2, name: guide.title, item: SITE_ORIGIN + path },
        ],
      },
    ],
  };
}

/** Plain-language summary for AI assistants, generated from the same copy as the pages. */
export function llmsText() {
  const link = (page: WebPage) => `- [${page.title}](${SITE_ORIGIN}${page.path}): ${page.description}`;
  const listed = WEB_PAGES.filter(page => page.prerender);
  return `# PiiiN（ピーン）

> ${WEB_PAGES[0].description}

- 種類: 姿勢改善アプリ（猫背など、姿勢の崩れへの気づきと習慣化を支援）
- 料金: 無料。課金・サブスクリプションなし。アカウント登録は任意
- 対応環境: ブラウザー版（${SITE_ORIGIN}/app）、macOS版。Windows版アプリはMicrosoft Storeでの公開準備中
- 仕組み: カメラで登録した基準姿勢からの変化を端末内で推定し、画面上のキャラクター「ピンアナゴ」がお知らせ
- プライバシー: 姿勢の推定のためにカメラ映像を運営者のサーバーへ送信しない
- できないこと: 医学的な診断・治療・矯正。姿勢改善の効果は保証しない

## 主なページ

${listed.filter(page => !page.path.startsWith("/guide/")).map(link).join("\n")}

## 姿勢改善ガイド

${listed.filter(page => page.path.startsWith("/guide/")).map(link).join("\n")}
`;
}
