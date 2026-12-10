use api_table_lib::http::{execute, RequestSpec};

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("ApiTableStudio/test")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap()
}

#[tokio::test]
async fn pull_bing_wallpaper_api() {
    let spec = RequestSpec {
        method: "GET".to_string(),
        url: "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=5".to_string(),
        query: vec![],
        headers: vec![],
        body: None,
        max_rows: Some(50),
    };

    let res = execute(&client(), &spec).await.expect("请求失败");

    println!(
        "status={} rows={} cols={} wrapper={:?}",
        res.result.status,
        res.result.total_rows,
        res.result.columns.len(),
        res.result.wrapper_key
    );
    for column in &res.result.columns {
        println!("  {:<30} {}", column.key, column.kind);
    }
    println!("first row: {}", serde_json::to_string_pretty(&res.result.rows[0]).unwrap());

    assert_eq!(res.result.status, 200);
    assert_eq!(res.result.total_rows, 5);
    assert_eq!(res.result.wrapper_key.as_deref(), Some("images"));
    assert_eq!(res.result.columns.len(), 15);
    assert!(res
        .result
        .columns
        .iter()
        .any(|column| column.key == "startdate"));
}