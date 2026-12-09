# Fleet Ops — 프로젝트·차량 배정 관리

GitHub Pages에서 실행되는 정적 웹앱입니다. 프로젝트 일정, 발주처, 현장 위치, 실행 인원, 법인차량 배정을 Supabase에 저장합니다. PC와 모바일 브라우저를 모두 지원합니다.

## 제공 기능

- 이메일/비밀번호 로그인 (Supabase Auth)
- 뷰어 / 관리자 역할 구분
- 월간 캘린더 및 프로젝트 목록 보기
- 프로젝트 등록·수정·삭제: 프로젝트명, 발주처, 현장 위치, 시작일/종료일, 직원 편성, 메모
- 프로젝트마다 차량 0대 이상 배정 가능
- 회사 차량 등록·수정·비활성화·복구
- 직원별 일정 중복 경고(기간이 겹치면 저장 전 확인창 표시)
- 차량별 일정 중복 경고
- 직원 명단 등록·수정·비활성화 및 프로젝트별 다중 직원 편성
- 월간 프로젝트 수, 배정 차량 수, 실행 인원, 등록 차량 요약
- 모바일 화면 대응 및 로그인 세션 유지
- GitHub Actions를 통한 GitHub Pages 자동 배포

## 프로젝트 구조

```text
fleet-ops-app/
├── .github/workflows/deploy.yml  # main 브랜치 push 시 자동 배포
├── supabase/schema.sql           # 전체 테이블, 트리거, RLS 정책
├── supabase/migration_employee_directory.sql # 기존 DB에 직원 관리 기능 추가
├── index.html                    # 앱 화면
├── styles.css                    # PC / 모바일 스타일
├── app.js                        # 로그인, 캘린더, 프로젝트·직원·차량 기능
├── config.js                     # Supabase URL / 브라우저용 키
└── README.md
```

## 1. Supabase 프로젝트 준비

1. [Supabase](https://supabase.com/)에서 새 프로젝트를 만듭니다.
2. 프로젝트의 **SQL Editor**를 엽니다.
3. 신규 Supabase DB라면 `supabase/schema.sql` 전체 내용을 붙여넣고 실행합니다. 기존 Fleet Ops DB를 업데이트하는 경우에는 `supabase/migration_employee_directory.sql`만 실행해 직원 관련 테이블과 RLS 정책을 추가합니다.
4. Supabase 프로젝트의 **Project Settings → API Keys**에서 Project URL과 브라우저용 **Publishable key**를 확인합니다. 기존 프로젝트라면 `anon` 키도 사용할 수 있습니다.
5. `config.js` 파일을 열고 아래 값 두 개를 실제 값으로 바꿉니다.

```js
window.APP_CONFIG = {
  SUPABASE_URL: "https://실제-프로젝트-id.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_실제키"
};
```

`config.js`에는 브라우저용 Publishable key(또는 기존 anon key)만 넣어야 합니다. `service_role`, Secret key, DB 비밀번호는 절대 넣으면 안 됩니다. 브라우저용 키는 웹페이지 소스에서 보이는 것이 정상이며, 실제 데이터 접근 권한은 SQL에 설정한 RLS 정책으로 제한됩니다.

## 2. 관리자 / 뷰어 계정 만들기

이 앱은 회원가입 화면을 제공하지 않습니다. 회사에서 승인한 계정을 Supabase에서 직접 생성하는 방식입니다.

1. Supabase **Authentication → Users**에서 `Add user`를 눌러 계정을 만듭니다. 회사 내부 계정은 필요에 따라 `Auto Confirm User`를 켜서 이메일 확인 절차 없이 로그인할 수 있게 합니다.
2. 관리자 계정과 뷰어 계정을 각각 생성합니다. 이메일과 비밀번호를 회사에서 안전하게 전달합니다.
3. 위 SQL의 사용자 생성 트리거가 새 계정의 `profiles` 행을 자동 생성하며, 기본 권한은 `viewer`입니다.
4. 관리자로 지정할 사용자의 UUID를 Authentication → Users에서 복사합니다.
5. SQL Editor에서 아래 SQL을 실행합니다.

```sql
-- 관리자 권한 부여 (UUID와 표시 이름 변경)
update public.profiles
set role = 'admin', display_name = '운영 관리자'
where id = '여기에-관리자-UUID';

-- 뷰어 권한 확인 / 지정
update public.profiles
set role = 'viewer', display_name = '현장 뷰어'
where id = '여기에-뷰어-UUID';
```

역할 변경은 SQL Editor에서만 할 수 있습니다. 웹앱에는 사용자 본인이 자신의 역할을 변경하는 기능이 없고, DB의 RLS 정책도 관리자만 프로젝트/직원/차량 데이터와 배정 정보를 변경하도록 강제합니다.

## 3. Supabase Auth URL 설정

Supabase **Authentication → URL Configuration**에서 다음을 설정합니다.

- Site URL: 실제 GitHub Pages 주소
- Redirect URLs: 실제 GitHub Pages 주소(예: `https://GITHUB-사용자명.github.io/저장소명/**`)를 허용 목록에 추가

일반적인 프로젝트 저장소 주소는 다음 형식입니다.

```text
https://GITHUB-사용자명.github.io/저장소명/
```

사용자명과 저장소명은 실제 값으로 바꿉니다. 커스텀 도메인을 쓰면 그 도메인도 URL 허용 목록에 추가합니다.

## 4. GitHub에 올리고 Pages 배포하기

1. GitHub에서 새 저장소를 만듭니다.
2. 이 폴더 안의 파일과 `.github` 폴더를 저장소 루트에 업로드합니다. 폴더 구조를 유지해야 합니다.
3. `config.js`에 Supabase URL과 Publishable key를 넣고 커밋합니다.
4. 저장소의 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 설정합니다.
5. `main` 브랜치에 push하면 `.github/workflows/deploy.yml`이 자동 실행되어 배포합니다.
6. 저장소의 **Actions** 탭에서 배포가 성공했는지 확인하고, Settings → Pages에 표시되는 주소로 접속합니다.

배포 후 코드 수정은 해당 파일을 GitHub 웹 편집기나 Codespaces에서 수정하고 `main`에 커밋하면 됩니다. 별도 빌드나 패키지 설치는 필요하지 않습니다.

## 5. 실제 사용 순서

1. 관리자로 로그인합니다.
2. 차량 관리에서 회사 법인차량을 먼저 등록합니다. 차량 이름, 차량 번호는 필수입니다.
3. 상단 사람 모양 버튼의 **직원 명단 관리**에서 직원을 추가합니다. 이름과 부서/소속을 입력할 수 있으며, 퇴사·휴직 등으로 편성 대상에서 제외할 직원은 비활성화합니다.
4. 프로젝트 등록에서 실행 인원 편성 목록의 직원을 여러 명 선택합니다. 선택된 직원 수가 실행 인원으로 자동 계산됩니다.
5. 선택한 직원이 다른 프로젝트의 일정과 겹치면 중복 프로젝트와 기간을 표시하고, 저장 시 계속 진행할지 확인합니다. 차량도 기존처럼 중복 배정 경고가 표시됩니다.
6. 차량이 필요한 경우 한 대 이상 선택하고, 차량이 필요 없으면 선택하지 않고 저장합니다.
7. 캘린더에서 날짜별 프로젝트를 누르면 상세 내용, 직원 명단, 배정 차량을 볼 수 있습니다.
8. 뷰어 계정은 프로젝트·직원 명단·차량 배정 현황을 조회할 수 있으며, 관리자 계정만 프로젝트·직원·차량 정보를 변경할 수 있습니다.

## 데이터 구조

- `profiles`: Supabase Auth 사용자와 앱 역할(admin/viewer)
- `projects`: 프로젝트 기본 정보와 일정, 기존 인원수/자유 입력 명단 호환 필드
- `vehicles`: 회사 차량 정보와 사용 가능 여부
- `project_vehicles`: 프로젝트와 차량의 다대다 배정 관계
- `employees`: 회사 직원 명단(이름, 부서/소속, 메모, 활성 여부)
- `project_staff`: 프로젝트와 직원의 다대다 편성 관계

기존 버전에서 저장한 인원수와 직접 입력 명단은 직원 ID 편성이 없는 프로젝트에서 호환용으로 유지됩니다. 해당 프로젝트에 새 직원을 선택하면 직원 명단 기반 정보로 전환됩니다.

프로젝트 일정은 시작일과 종료일을 저장합니다. 하루짜리 프로젝트라면 시작일과 종료일을 같은 날짜로 입력합니다. 캘린더에서는 기간에 해당하는 날짜마다 프로젝트가 표시됩니다. 직원 충돌 검사는 두 프로젝트의 시작일·종료일이 하루라도 겹치고 동일한 직원이 배정된 경우를 대상으로 합니다. 경고는 저장 전 확인 방식이며 관리자가 중복 사실을 확인하고 계속 저장할 수 있습니다.

## 보안 및 운영 주의사항

- 회사 데이터는 로그인한 계정만 읽을 수 있습니다. 쓰기 권한은 관리자 역할에만 허용됩니다.
- RLS가 데이터 접근 권한을 실제 DB에서 검사하므로, 화면에서 버튼을 숨기는 것만으로 권한을 보호하지 않습니다.
- Publishable/anon key는 공개되어도 되는 브라우저용 키입니다. Secret/service_role key는 프론트엔드나 GitHub 저장소에 넣지 마세요.
- GitHub 저장소를 공개로 만들면 HTML/CSS/JS 소스와 브라우저용 키가 공개됩니다. 회사 정책상 소스 공개가 허용되지 않으면 저장소 공개 범위와 GitHub Pages 플랜을 확인하세요. 데이터 자체는 Supabase 인증과 RLS로 보호해야 합니다.
- 직원 및 차량의 중복 일정 검사는 저장 전 경고 방식입니다. 관리자가 경고를 확인하고 계속 저장할 수 있으므로, 중복 배정을 절대 허용하지 않는 운영 정책이라면 서버 측 예약 검증을 추가해야 합니다.
- 직원은 삭제 대신 비활성화하는 것을 권장합니다. 기존 프로젝트의 편성 이력을 유지하면서 신규 프로젝트에는 선택되지 않게 됩니다. 직원 이름과 부서 등 업무에 필요한 최소한의 정보만 등록하세요.

## 문제 해결

- **config.js 설정 메시지가 표시됨:** `config.js`의 URL과 key가 실제 값인지 확인합니다.
- **로그인 후 프로필을 찾을 수 없음:** `schema.sql` 실행 여부와 Authentication → Users에 계정이 존재하는지 확인합니다. 기존 계정을 SQL 적용 전에 만들었다면 프로필 트리거가 소급 적용되지 않으므로 아래 SQL로 프로필을 추가하세요.

```sql
insert into public.profiles (id, display_name, role)
values ('기존-사용자-UUID', '사용자 이름', 'viewer')
on conflict (id) do nothing;
```

- **직원 명단이 로드되지 않거나 employees/project_staff 테이블 오류가 표시됨:** 기존 DB라면 `supabase/migration_employee_directory.sql`을 SQL Editor에서 실행했는지 확인합니다. 신규 DB라면 업데이트된 `supabase/schema.sql`을 실행합니다.
- **데이터 조회 권한 오류:** SQL Editor에서 스키마 또는 마이그레이션 SQL을 실행했는지, 로그인한 Auth 사용자에게 `profiles` 행이 있는지 확인합니다.
- **Pages 배포 실패:** Actions 탭에서 오류를 확인하고, Pages Source가 GitHub Actions인지 확인합니다.
