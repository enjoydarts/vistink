import { readFile, writeFile } from "node:fs/promises";
import { format } from "prettier";

const source = "https://www.jma.go.jp/bosai/common/const/area.json";
const file = process.argv[2];
if (!file)
  throw new Error("Usage: node scripts/generate-jma-areas.ts area.json");

// The JIS X 0401 prefecture prefix identifies the prefecture in a class20 code.
// The forecast office itself comes from JMA's parent relationships below.
const prefectures = (
  "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 " +
  "埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 " +
  "岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 " +
  "鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 " +
  "佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県"
).split(" ");

interface AreaNode {
  name: string;
  parent: string;
}
type AreaList = Record<
  "offices" | "class10s" | "class15s" | "class20s",
  Record<string, AreaNode>
>;
const areas: AreaList = JSON.parse(await readFile(file, "utf8"));
const byMunicipality = new Map<string, { name: string; office: string }[]>();
for (const [id, { name, parent }] of Object.entries(areas.class20s)) {
  const office = areas.class10s[areas.class15s[parent]?.parent]?.parent;
  const municipality = id.slice(0, 5);
  if (
    !/^\d{7}$/.test(id) ||
    !name ||
    /\s/u.test(name) ||
    !areas.offices[office]
  )
    throw new Error(`Invalid class20 area: ${id}`);
  const group = byMunicipality.get(municipality) ?? [];
  group.push({ name, office });
  byMunicipality.set(municipality, group);
}

const byPrefecture: Record<string, Record<string, Set<string>>> = {};
for (const [id, areas] of byMunicipality) {
  const prefecture = prefectures[Number(id.slice(0, 2)) - 1];
  if (!prefecture) throw new Error(`Unknown prefecture for ${id}`);
  const offices = (byPrefecture[prefecture] ??= {});
  for (const { name, office } of areas)
    (offices[office] ??= new Set()).add(name);
  // Areas subdivided within the same municipality share a municipality code.
  // Add the municipality name only when every subdivision has the same office.
  if (
    areas.length > 1 &&
    areas.every(({ office }) => office === areas[0].office)
  ) {
    const firstName = areas[0].name;
    const candidate = Array.from(
      firstName.matchAll(/[市町村]/gu),
      ({ index }) => firstName.slice(0, index + 1),
    ).findLast((name) => areas.every((area) => area.name.startsWith(name)));
    if (!candidate)
      throw new Error(`Expected a shared municipality name for ${id}`);
    offices[areas[0].office].add(candidate);
  }
}

const output = Object.fromEntries(
  prefectures.map((prefecture) => {
    const offices = byPrefecture[prefecture];
    if (!offices) throw new Error(`Missing prefecture ${prefecture}`);
    return [
      prefecture,
      Object.fromEntries(
        Object.entries(offices)
          .sort()
          .map(([office, names]) => [office, [...names].sort().join(" ")]),
      ),
    ];
  }),
);
await writeFile(
  new URL("../src/providers/jma-areas.ts", import.meta.url),
  await format(
    `// 出典：気象庁 (${source})\n` +
      `// 気象庁の予報区域データを市区町村名からの検索用に加工。\n` +
      `// Generate with: node scripts/generate-jma-areas.ts area.json\n` +
      `export const jmaPrefectures: Readonly<Record<string, Readonly<Record<string, string>>>> = ${JSON.stringify(output)};\n`,
    { parser: "typescript" },
  ),
);
