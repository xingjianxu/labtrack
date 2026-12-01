use super::*;
use axum::http::header;
use std::collections::{HashMap, HashSet};

const HEADER: &str = "person_id,name,kind,email";

pub(super) async fn template(
    State(app): State<App>,
    h: HeaderMap,
) -> ApiResult<impl axum::response::IntoResponse> {
    admin(&app, &h, false).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=labtrack-members.csv",
            ),
        ],
        format!("{HEADER}\r\n"),
    ))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Upload {
    csv: String,
}

#[derive(Serialize)]
pub(super) struct Report {
    valid: bool,
    rows: Vec<Diagnostic>,
}
#[derive(Serialize)]
struct Diagnostic {
    line: usize,
    errors: Vec<ApiError>,
}
impl Diagnostic {
    fn invalid(line: usize, code: &'static str, message: &'static str) -> Self {
        let mut row = Self {
            line,
            errors: Vec::new(),
        };
        row.error(code, message);
        row
    }

    fn error(&mut self, code: &'static str, message: &'static str) {
        self.errors.push(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            code,
            message,
        ));
    }
}
struct Member {
    line: usize,
    person: Option<Uuid>,
    name: String,
    kind: String,
    email: String,
}

async fn validate(db: &mut PgConnection, input: &str) -> ApiResult<(Report, Vec<Member>)> {
    if input.is_empty() {
        return Err(ApiError::invalid());
    }
    let mut report = Report {
        valid: false,
        rows: Vec::new(),
    };
    let mut members = Vec::new();
    let mut records = match super::csv::records(input) {
        Ok(records) => records.into_iter(),
        Err(line) => {
            report
                .rows
                .push(Diagnostic::invalid(line, "CSV_SYNTAX", "CSV 引号格式错误"));
            return Ok((report, members));
        }
    };
    let header_valid = records
        .next()
        .is_some_and(|(_, fields)| fields.iter().map(String::as_str).eq(HEADER.split(',')));
    if !header_valid {
        report.rows.push(Diagnostic::invalid(
            1,
            "CSV_HEADER",
            "列名须为 person_id,name,kind,email",
        ));
        return Ok((report, members));
    }
    if records.len() == 0 {
        report
            .rows
            .push(Diagnostic::invalid(1, "EMPTY_BATCH", "请至少填写一行成员"));
        return Ok((report, members));
    }
    let mut emails = HashSet::new();
    let mut persons = HashSet::new();
    for (line, fields) in records {
        let mut diag = Diagnostic {
            line,
            errors: Vec::new(),
        };
        if let [id, name, kind, email] = fields.as_slice() {
            let name = name.trim().to_owned();
            let kind = kind.trim().to_owned();
            let person = if id.trim().is_empty() {
                None
            } else {
                match Uuid::parse_str(id.trim()) {
                    Ok(id) => {
                        if !persons.insert(id) {
                            diag.error("DUPLICATE_PERSON", "本批次重复使用此档案");
                        }
                        Some(id)
                    }
                    Err(_) => {
                        diag.error("INVALID_PERSON_ID", "人员标识格式错误");
                        None
                    }
                }
            };
            if person.is_none() && (name.is_empty() || name.contains('\0')) {
                diag.error("INVALID_NAME", "新建档案需填写有效姓名");
            }
            if !matches!(kind.as_str(), "student" | "advisor") {
                diag.error("INVALID_KIND", "类别仅允许 student 或 advisor");
            }
            let email = match credentials::email(email) {
                Ok(email) => {
                    if !emails.insert(email.clone()) {
                        diag.error("DUPLICATE_EMAIL", "本批次登录邮箱重复");
                    }
                    email
                }
                Err(_) => {
                    diag.error("INVALID_EMAIL", "登录邮箱格式错误");
                    String::new()
                }
            };
            members.push(Member {
                line,
                person,
                name,
                kind,
                email,
            });
        } else {
            diag.error("COLUMN_COUNT", "每行须包含四列");
        }
        report.rows.push(diag);
    }
    let profiles: Vec<(Uuid, String, bool, bool)> = sqlx::query_as(
        "SELECT p.id,p.kind,p.in_group,a.id IS NOT NULL FROM labtrack.person p
        LEFT JOIN labtrack.account a ON a.person_id=p.id WHERE p.id=ANY($1)",
    )
    .bind(persons.into_iter().collect::<Vec<_>>())
    .fetch_all(&mut *db)
    .await?;
    let profiles: HashMap<_, _> = profiles
        .into_iter()
        .map(|(id, k, g, b)| (id, (k, g, b)))
        .collect();
    let used: Vec<String> =
        sqlx::query_scalar("SELECT login_email FROM labtrack.account WHERE login_email=ANY($1)")
            .bind(emails.into_iter().collect::<Vec<_>>())
            .fetch_all(db)
            .await?;
    let used: HashSet<_> = used.into_iter().collect();
    let mut iter = members.iter().peekable();
    for diag in &mut report.rows {
        let Some(member) = iter.next_if(|m| m.line == diag.line) else {
            continue;
        };
        if used.contains(&member.email) {
            diag.error("EMAIL_ALREADY_EXISTS", "登录邮箱已占用");
        }
        if let Some(person) = member.person {
            match profiles.get(&person) {
                None => diag.error("PERSON_NOT_FOUND", "指定档案不存在"),
                Some((_, _, true)) => diag.error("PERSON_ACCOUNT_EXISTS", "此档案已开户"),
                Some((k, g, _)) if !g || k != &member.kind => {
                    diag.error("PERSON_INELIGIBLE", "档案类别不符或人员不在组")
                }
                _ => (),
            }
        }
    }
    report.valid = report.rows.iter().all(|r| r.errors.is_empty());
    Ok((report, members))
}

pub(super) async fn preview(
    State(app): State<App>,
    h: HeaderMap,
    Body(upload): Body<Upload>,
) -> ApiResult<Json<Report>> {
    let (mut tx, _) = admin(&app, &h, false).await?;
    let (report, _) = validate(&mut tx, &upload.csv).await?;
    Ok(Json(report))
}
pub(super) async fn commit(
    State(app): State<App>,
    h: HeaderMap,
    Body(upload): Body<Upload>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let (mut tx, actor) = admin(&app, &h, true).await?;
    let (report, members) = validate(&mut tx, &upload.csv).await?;
    if !report.valid {
        return Ok((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"code":"BATCH_INVALID","message":"请修正 CSV 后重新预检","report":report})),
        ));
    }
    let mut accounts = Vec::new();
    for m in members {
        let id = match m.person {
            Some(id) => id,
            None => sqlx::query_scalar(
                "INSERT INTO labtrack.person(name,kind,in_group) VALUES($1,$2,true) RETURNING id",
            )
            .bind(m.name)
            .bind(m.kind)
            .fetch_one(&mut *tx)
            .await?,
        };
        let account = sqlx::query_scalar(
            "INSERT INTO labtrack.account(person_id,login_email) VALUES($1,$2) RETURNING id",
        )
        .bind(id)
        .bind(&m.email)
        .fetch_one(&mut *tx)
        .await?;
        let (url, expires) = accounts::issue_link(&app, &mut tx, account, id).await?;
        accounts.push(
            json!({"line":m.line,"personId":id,"email":m.email,"setupUrl":url,"expiresAt":expires}),
        );
        record(&mut tx, actor, "batch_open_account", account).await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"accounts":accounts}))))
}
