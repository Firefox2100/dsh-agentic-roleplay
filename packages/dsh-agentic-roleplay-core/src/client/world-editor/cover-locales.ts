import type { Dictionaries } from '../i18n.ts'

export type CoverLocaleKey = 'title' | 'help' | 'remove'
export const dictionaries: Dictionaries<CoverLocaleKey> = {
  en: { title: "World cover", help: "Upload a PNG to show on the world card.", remove: "Remove cover" },
  zh: { title: "世界封面", help: "上传 PNG 图片以显示在世界卡片上。", remove: "移除封面" },
  ja: { title: "ワールドの表紙", help: "ワールドカードに表示する PNG をアップロードします。", remove: "表紙を削除" },
  es: { title: "Portada del mundo", help: "Sube un PNG para mostrarlo en la tarjeta del mundo.", remove: "Quitar portada" },
  fr: { title: "Couverture du monde", help: "Importez un PNG à afficher sur la carte du monde.", remove: "Retirer la couverture" },
  de: { title: "Weltcover", help: "Lade ein PNG für die Weltkarte hoch.", remove: "Cover entfernen" },
  ru: { title: "Обложка мира", help: "Загрузите PNG для отображения на карточке мира.", remove: "Удалить обложку" },
  pt: { title: "Capa do mundo", help: "Carregue um PNG para mostrar no cartão do mundo.", remove: "Remover capa" },
}
