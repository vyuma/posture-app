import { t, useAppLanguage } from "../i18n";
export function ConsentDetails() {
  useAppLanguage();
  return <div className="account-consent-details">
    <p>{t("利用の継続と姿勢維持習慣の分析のため、測定日時・時間・姿勢スコア・端末情報を送信します。出生時の性別・年齢は任意、表示言語は設定から取得します。")}</p>
    <p>{t("保存は最大24か月。映像・関節座標は送りません。過去の記録は選択した場合だけ送信します。")}</p>
    <p>{t("参加は任意です。参加しなくても記録やコレクションを利用できます。同意は次回も有効で、設定からいつでも撤回できます。")}</p>
  </div>;
}
