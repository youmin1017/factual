package calendar

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

// A trimmed copy of data.gov.tw's answer for the dataset (ADR-151).
const datasetJSON = `{"success":true,"result":{"distribution":[
 {"resourceDescription":"113年中華民國政府行政機關辦公日曆表","resourceFormat":"CSV","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/FileConversion?filename=dgpa\/files\/202407\/777.csv&nfix=&name=113年中華民國政府行政機關辦公日曆表.csv"},
 {"resourceDescription":"113年中華民國政府行政機關辦公日曆表_Google行事曆專用","resourceFormat":"CSV","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/FileConversion?filename=dgpa\/files\/202407\/82b.csv"},
 {"resourceDescription":"114年中華民國政府行政機關辦公日曆表","resourceFormat":"CSV","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/FileConversion?filename=dgpa\/files\/202407\/22f.csv"},
 {"resourceDescription":"114年中華民國政府行政機關辦公日曆表(1141020更新)","resourceFormat":"CSV","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/FileConversion?filename=dgpa\/files\/202510\/b84.csv"},
 {"resourceDescription":"115年中華民國政府行政機關辦公日曆表","resourceFormat":"CSV","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/FileConversion?filename=dgpa\/files\/202506\/a52.csv"},
 {"resourceDescription":"說明文件","resourceFormat":"PDF","resourceDownloadUrl":"https:\/\/www.dgpa.gov.tw\/x.pdf"}
]}}`

func TestPickSources(t *testing.T) {
	var d dataset
	if err := json.Unmarshal([]byte(datasetJSON), &d); err != nil {
		t.Fatal(err)
	}
	got := pickSources(d)
	if len(got) != 3 || got[0].Year != 2024 || got[1].Year != 2025 || got[2].Year != 2026 {
		t.Fatalf("sources = %+v", got)
	}
	// The Google Calendar file is another format; the corrected file wins.
	if got[1].URL != "https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202510/b84.csv" {
		t.Fatalf("114 = %+v", got[1])
	}
	// Chinese in a URL is percent-encoded.
	want := "https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202407/777.csv&nfix=&name=113%E5%B9%B4"
	if len(got[0].URL) < len(want) || got[0].URL[:len(want)] != want {
		t.Fatalf("113 url = %q", got[0].URL)
	}
}

func TestParseBig5(t *testing.T) {
	// The government's correction of 2025 (114年…(1141020更新)) is Big5; it
	// added 行憲紀念日 and two days off in lieu.
	raw, err := os.ReadFile("testdata/114_big5.csv")
	if err != nil {
		t.Fatal(err)
	}
	years, err := Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	if len(years) != 1 || years[0].Year != 2025 || len(years[0].Days) != 365 {
		t.Fatalf("years = %d, first = %d", len(years), years[0].Year)
	}
	christmas := years[0].Days[time.Date(2025, 12, 25, 0, 0, 0, 0, time.UTC).YearDay()-1]
	if !christmas.Off || christmas.Note != "行憲紀念日" {
		t.Fatalf("2025-12-25 = %+v", christmas)
	}
}
