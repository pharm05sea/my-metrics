# 제품기획개발 지표 사전

건강식품·일반식품 신제품 기획개발 과제의 월간 지표(2025-01 ~ 2026-11)를 **정의서 한 장씩**으로 정리하고, 카드와 대시보드가 그 정의서대로만 값을 계산하는 정적 웹 앱입니다.
정의서(`metrics/` 폴더의 JSON)를 고치거나 새로 넣으면 코드를 고치지 않아도 카드가 바뀝니다.

> 데이터는 모두 **합성(가상) 데이터**입니다. 제품명·협력사명·원가·일정은 난수로 만든 값이며 실제 회사·제품·거래처 정보가 아닙니다. (`docs/데이터_사전.md` 1장)

## 돌려보기

```
python -m http.server 8000
```

브라우저에서 `http://localhost:8000` 을 엽니다. 처음 열 때 데이터 엔진(DuckDB-WASM)을 jsdelivr에서, 차트 라이브러리(plotly)를 cdnjs에서 받습니다. 테이블은 SQL에 나올 때 그 테이블만 받습니다. 서버 함수도 API 키도 없습니다.

## 데이터 (`data/`)

| 테이블 | 한 행의 의미 | 행 수 |
|---|---|---|
| partners | 협력사 1곳 (제조사·원료사·포장재사·시험·분석기관) | 150 |
| projects | 신제품 개발 과제 1건 | 460 |
| milestones | 과제의 단계별 마일스톤 1건 | 3,499 |
| cost_estimates | 과제별 원가 견적 버전 1건 | 1,070 |
| project_volumes | 과제별 연간 계획 생산 수량 (합성·가정값) | 460 |
| partner_contracts | 협력사 계약 1건 (합성·가정) | 150 |
| project_partners | 과제 × 협력사 × 역할 (합성·가정) | 1,126 |
| partner_evaluations | 협력사 적격 평가 1회 (합성·가정) | 291 |
| quality_issues | 품질 이슈 1건 (합성·가정) | 241 |
| metric_targets | 보고서 목표 대비 표시용 가정 목표값 | 7 |

- 데이터 기간: 2025-01 ~ 2026-11. 원본(2025-01 ~ 12)을 같은 규칙으로 2026-11까지 이어 붙인 합성 확장본입니다. 계획·목표 일자는 그 뒤 일자를 포함합니다.
- 컬럼 설명, 테이블 관계, 확정된 업무 규칙과 미정 항목은 `docs/데이터_사전.md`, 관계도는 `erd.html`에 있습니다.

## 지표 정의서 (`metrics/index.json`에 등록된 12개)

| id | 이름 | 단위 |
|---|---|---|
| milestone_ontime_rate | 월간 개발 마일스톤 일정 준수율 | % |
| milestone_delay_count | 월간 마일스톤 지연 건수 | 건 |
| milestones_completed | 월간 완료 마일스톤 수 | 건 |
| avg_delay_days | 평균 지연 일수 | 일 |
| project_total | 전체 과제 수 | 개 |
| project_status_active | 과제 상태: 진행중 | 개 |
| new_projects_started | 월간 신규 착수 과제 수 | 개 |
| partner_type_active_projects | 진행 과제 중 제조사 비율 | % |
| confirmed_estimate_projects | 확정 견적 보유 과제 수 | 개 |
| cost_vs_target_confirmed | 확정 견적 목표 초과 비율 | % |
| cost_ratio_volume_weighted | 확정 견적 원가율(수량 가중) | % |
| confirmed_estimate_sale_price | 확정 견적 예상 판매가(원가율 20%) | 원 |

각 정의서의 분자·분모·기간·거르기·제외·최소 표본, 계산 SQL, 출처 컬럼, 버린 정의와 그 이유는 해당 JSON 파일과 화면의 카드에서 볼 수 있습니다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `metrics/*.json` | **정의서**: 여섯 요소, 계산 SQL, 출처(계보), 버린 정의와 이유 |
| `metrics/index.json` | 카드로 보여 줄 정의서 파일 이름 목록 |
| `dashboard.json` | 대시보드 탭 구성. «위에 크게(headline)»와 «월별 추이(trends)»에 둘 지표를 정의서 id로만 적는다. 값은 카드와 같은 계산을 읽는다 |
| `views/*.json` · `views/index.json` | 마일스톤 일정 · 원가 관리 · 허가·표시 관리 · 제조사 관리 · 보고서 메뉴의 조회 목록 정의(이름, 목적, SQL, 출처, 주의) |
| `app.js` · `index.html` · `style.css` | 화면. 지표 이름도 «무엇을 셀지»도 들어 있지 않다 |
| `data/*.csv` · `data/*.parquet` · `schema.json` | 합성 데이터 10개 테이블과 테이블 설명 |
| `docs/데이터_사전.md` | 데이터 사전 |
| `erd.html` | 테이블 관계도 (Mermaid) |

## 정의서 한 장의 모양

```json
{
  "id": "milestone_ontime_rate",
  "name": "월간 개발 마일스톤 일정 준수율",
  "purpose": "무엇을 재려는지 한 문장",
  "kind": "base",
  "unit": "%",
  "elements": {
    "numerator": "…", "denominator": "…", "period": "…", "filter": "…", "exclusion": "…",
    "min_sample": { "value": null, "reason": "…" }
  },
  "sql": "SELECT … AS numerator, … AS denominator FROM milestones … WHERE planned_completion_date BETWEEN DATE '{month_start}' AND DATE '{month_end}'",
  "sources": ["milestones.planned_completion_date", "milestones.actual_completion_date"],
  "rejected": [ { "name": "버린 정의", "sql": "…", "reason": "버린 이유" } ],
  "unanswerable": "이 지표로 답할 수 없는 것"
}
```

- SQL은 `numerator` 열(비율이면 `denominator` 열도)을 돌려줍니다. `{month}` · `{month_start}` · `{month_end}`는 화면의 기준월로 바뀝니다.
- 비율 지표는 `numerator ÷ denominator × 100`으로 계산하고, 분모가 `min_sample` 미만이면 값을 표시하지 않습니다.
- 요소가 비어 있으면 카드에 **정의 미완성**이 뜨고, 어느 요소가 비었는지 알려 줍니다.

## 지키는 것

- **읽기만 합니다.** SELECT · WITH로 시작하는 한 문장만 실행합니다. 정의서에 바꾸는 명령이 들어 있으면 그 카드만 «계산 오류»가 됩니다.
- 모든 숫자 옆에 SQL이 있습니다(카드의 «SQL 보기»).
- 계산은 브라우저 안에서만 합니다.
