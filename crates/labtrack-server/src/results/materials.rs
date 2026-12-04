use crate::{
    api::{ApiError, ApiResult},
    files::{Access, Metadata, Owner},
};
use sqlx::{AssertSqlSafe, PgConnection};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub(super) enum MaterialDomain {
    Book,
    Project,
    Publication,
}
// Table and column names come from the domain enum. Record data is bound separately.
impl MaterialDomain {
    fn table(self) -> &'static str {
        match self {
            Self::Book => "labtrack.book_material",
            Self::Project => "labtrack.project_material",
            Self::Publication => "labtrack.publication_material",
        }
    }
    fn key(self) -> &'static str {
        match self {
            Self::Book => "book_id",
            Self::Project => "project_id",
            Self::Publication => "publication_id",
        }
    }
    pub(super) async fn current(self, db: &mut PgConnection, id: Uuid) -> ApiResult<Vec<Metadata>> {
        let sql = format!(
            "SELECT file.id,file.domain,file.owner_id,file.purpose,file.filename,file.media_type,
                file.byte_length,file.sha256,file.uploader_id
             FROM {} material JOIN labtrack.file ON file.id=material.file_id
             WHERE material.{}=$1 ORDER BY material.purpose",
            self.table(),
            self.key()
        );
        Ok(sqlx::query_as(AssertSqlSafe(sql))
            .bind(id)
            .fetch_all(db)
            .await?)
    }
    pub(super) async fn check(
        self,
        db: &mut PgConnection,
        owner: &Owner,
        action: Access,
    ) -> ApiResult<bool> {
        let current: Option<Uuid> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT file_id FROM {} WHERE {}=$1 AND purpose=$2",
            self.table(),
            self.key()
        )))
        .bind(owner.id)
        .bind(&owner.purpose)
        .fetch_optional(db)
        .await?;
        match action {
            Access::Read(file) => Ok(current == Some(file)),
            Access::Add if current.is_none() => Ok(true),
            Access::Replace(file) | Access::Unlink(file) if current == Some(file) => Ok(true),
            _ => Err(reference_conflict()),
        }
    }
}
fn reference_conflict() -> ApiError {
    ApiError::conflict("FILE_REFERENCE_CONFLICT", "文件引用已改变，请刷新")
}

pub(super) async fn change(
    domain: MaterialDomain,
    db: &mut PgConnection,
    owner: &Owner,
    previous: Option<Uuid>,
    next: Option<Uuid>,
) -> ApiResult<()> {
    let result = match (previous, next) {
        (None, Some(file)) => {
            sqlx::query(AssertSqlSafe(format!(
                "INSERT INTO {table} ({key},purpose,file_id) VALUES ($1,$2,$3)
                 ON CONFLICT ({key},purpose) DO NOTHING",
                table = domain.table(),
                key = domain.key()
            )))
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(file)
            .execute(db)
            .await?
        }
        (Some(previous), Some(next)) => {
            sqlx::query(AssertSqlSafe(format!(
                "UPDATE {table} SET file_id=$4
                 WHERE {key}=$1 AND purpose=$2 AND file_id=$3",
                table = domain.table(),
                key = domain.key()
            )))
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(previous)
            .bind(next)
            .execute(db)
            .await?
        }
        (Some(previous), None) => {
            sqlx::query(AssertSqlSafe(format!(
                "DELETE FROM {table} WHERE {key}=$1 AND purpose=$2 AND file_id=$3",
                table = domain.table(),
                key = domain.key()
            )))
            .bind(owner.id)
            .bind(&owner.purpose)
            .bind(previous)
            .execute(db)
            .await?
        }
        (None, None) => return Err(ApiError::internal()),
    };
    if result.rows_affected() != 1 {
        return Err(reference_conflict());
    }
    Ok(())
}
