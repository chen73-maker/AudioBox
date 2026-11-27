use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectLink {
    Source,
    Sponsor,
    Issues,
    Releases,
}

#[derive(Deserialize)]
struct ProjectLinks<'a> {
    source: &'a str,
    sponsor: &'a str,
    issues: &'a str,
    releases: &'a str,
}

#[tauri::command]
pub async fn open_project_link(link: ProjectLink) -> Result<(), String> {
    let links: ProjectLinks<'_> =
        serde_json::from_str(include_str!("../../../shared/project-links.json"))
            .map_err(|_| "无法读取开源项目链接。")?;
    let url = match link {
        ProjectLink::Source => links.source,
        ProjectLink::Sponsor => links.sponsor,
        ProjectLink::Issues => links.issues,
        ProjectLink::Releases => links.releases,
    };
    tauri::async_runtime::spawn_blocking(move || crate::windows_dialog::open_link(url))
        .await
        .map_err(|_| "打开项目链接的操作已中断。".to_owned())?
}
