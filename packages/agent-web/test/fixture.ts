import { Database } from "bun:sqlite"

/** A small pharm.sqlite with the columns prepharm's be/pipeline/kms.py writes. */
export function seedPharm(path: string) {
  const seed = new Database(path)
  seed.run("CREATE TABLE meta (key, value)")
  seed.run("CREATE TABLE product (seq, name, name_en, company, kind, class, status, image)")
  seed.run("CREATE TABLE ingredient (seq, code, name, base, qty, unit)")
  seed.run("CREATE TABLE ingredient_dur (code, dur)")
  seed.run("CREATE TABLE alias (name, base)")
  seed.run("CREATE TABLE dur (kind, dur, mix, name, partner, partner_mix, partner_name, detail, reason, form, remark)")
  seed.run("CREATE TABLE guide (seq, efficacy, usage, warning, caution, interaction, side_effect, storage, updated)")
  seed.run("CREATE TABLE recall (seq, product, company, reason, date)")
  seed.run("CREATE TABLE interaction (base, other, via, verdict, evidence, example, source, reviewed)")
  seed.run("INSERT INTO meta VALUES ('data_date', '2026-12-23')")
  seed.run(`INSERT INTO product VALUES
  ('1', '타이레놀정500밀리그람(아세트아미노펜)', 'Tylenol Tablet 500mg', '켄뷰', '일반의약품', '', '정상', NULL),
  ('2', '게보린정', 'Geworin', '삼진제약(주)', '일반의약품', '', '정상', NULL),
  ('3', '부루펜정200밀리그램(이부프로펜)', 'Brufen', '삼일제약(주)', '일반의약품', '', '정상', NULL),
  ('4', '빈정보정', '', '회사', '일반의약품', '', '정상', NULL)`)
  seed.run(`INSERT INTO ingredient VALUES
  ('1', 'M1', '아세트아미노펜', '아세트아미노펜', '500', '밀리그램'),
  ('2', 'M1', '아세트아미노펜', '아세트아미노펜', '300', '밀리그램'),
  ('2', 'M9', '카페인무수물', '카페인무수물', '50', '밀리그램'),
  ('3', 'M3', '이부프로펜', '이부프로펜', '200', '밀리그램'),
  ('8', 'M8', '와파린나트륨', '와파린나트륨', '2', '밀리그램'),
  ('9', 'M7', '메토트렉세이트', '메토트렉세이트', '2.5', '밀리그램')`)
  seed.run("INSERT INTO ingredient_dur VALUES ('M1', 'D1'), ('M3', 'D3'), ('M7', 'D7'), ('M8', 'D8')")
  seed.run("INSERT INTO alias VALUES ('warfarin', '와파린')")
  seed.run(`INSERT INTO dur VALUES
  ('pairs', 'D7', NULL, '메토트렉세이트', 'D3', NULL, '이부프로펜', NULL, '독성 증가', NULL, NULL),
  ('pairs', 'D7', 'D99', '메토트렉세이트', 'D1', NULL, '아세트아미노펜', NULL, '복합제만', NULL, NULL),
  ('age', 'D1', NULL, '아세트아미노펜', NULL, NULL, NULL, '12세 미만', NULL, '서방정', NULL),
  ('pregnancy', 'D3', NULL, '이부프로펜', NULL, NULL, NULL, '2등급', NULL, NULL, NULL)`)
  seed.run(
    "INSERT INTO guide VALUES ('3', '두통', '1회 1정', NULL, '만 12세 미만의 소아는 이 약을 복용하지 마십시오. 신장질환 환자는 상의하십시오.', '항응고제와 상의', NULL, NULL, '2026-01-01')",
  )
  seed.run("INSERT INTO recall VALUES ('2', '게보린정', '삼진제약(주)', '품질부적합', '20260101')")
  seed.run(
    "INSERT INTO interaction VALUES ('이부프로펜', '와파린나트륨', '쿠마린계 항응고제', 'check', '상의하십시오.', '부루펜정', 'e약은요', '')",
  )
  seed.close()
}
