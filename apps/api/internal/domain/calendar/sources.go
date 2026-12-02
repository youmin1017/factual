package calendar

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/shared/apperr"
)

// The calendar on data.gov.tw (ADR-151): the dataset 中華民國政府行政機關辦公
// 日曆表 lists every year's file (on www.dgpa.gov.tw) through data.gov.tw's
// API, so the files can be listed and imported without looking for them.
// Nothing reaches data.gov.tw unless the admin opens the holidays page.
const (
	DatasetPage = "https://data.gov.tw/dataset/14718"
	datasetAPI  = "https://data.gov.tw/api/v2/rest/dataset/14718"
)

// Source is the file of one year's office calendar.
type Source struct {
	Year  int32
	Title string
	URL   string
}

// dataset is the part of data.gov.tw's answer that lists the files.
type dataset struct {
	Success bool `json:"success"`
	Result  struct {
		Distribution []struct {
			Description string `json:"resourceDescription"`
			Format      string `json:"resourceFormat"`
			DownloadURL string `json:"resourceDownloadUrl"`
		} `json:"distribution"`
	} `json:"result"`
}

var (
	// 115年中華民國政府行政機關辦公日曆表: the year, 民國.
	titleYear = regexp.MustCompile(`^\s*(\d{2,3})\s*年`)
	// .../dgpa/files/202510/...: when the file was put up.
	filesMonth = regexp.MustCompile(`files/(\d{6})/`)
)

// Sources lists the newest office-calendar file of each year in the dataset.
func (s *Service) Sources(ctx context.Context) ([]Source, error) {
	body, err := s.fetch(ctx, s.dataset)
	if err != nil {
		return nil, err
	}
	var d dataset
	if err := json.Unmarshal([]byte(body), &d); err != nil || !d.Success {
		return nil, apperr.BadRequest("fetch_failed", "data.gov.tw did not list the dataset's files")
	}
	return pickSources(d), nil
}

// pickSources keeps, for each year, the newest CSV of the office calendar:
// the Google Calendar files are another format, and a corrected file (114
// 年…(1141020更新)) is put up later than the one it corrects, which the
// month in its path says (the later one in the list when they agree).
func pickSources(d dataset) []Source {
	type pick struct {
		src     Source
		version string
	}
	best := map[int32]pick{}
	for _, r := range d.Result.Distribution {
		if !strings.EqualFold(strings.TrimSpace(r.Format), "CSV") || strings.Contains(r.Description, "Google") {
			continue
		}
		m := titleYear.FindStringSubmatch(r.Description)
		if m == nil || r.DownloadURL == "" {
			continue
		}
		roc, _ := strconv.Atoi(m[1])
		year := int32(roc + 1911)
		version := ""
		if v := filesMonth.FindStringSubmatch(r.DownloadURL); v != nil {
			version = v[1]
		}
		if b, ok := best[year]; ok && version < b.version {
			continue
		}
		best[year] = pick{
			src:     Source{Year: year, Title: strings.TrimSpace(r.Description), URL: asciiURL(r.DownloadURL)},
			version: version,
		}
	}
	out := make([]Source, 0, len(best))
	for _, b := range best {
		out = append(out, b.src)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Year < out[j].Year })
	return out
}

// asciiURL percent-encodes what a URL should not carry as it is: the
// dataset gives some file names in Chinese, unencoded.
func asciiURL(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= 0x80 || c == ' ' {
			fmt.Fprintf(&b, "%%%02X", c)
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}

func (h *Handlers) ListHolidaySources(ctx context.Context, _ api.ListHolidaySourcesRequestObject) (api.ListHolidaySourcesResponseObject, error) {
	sources, err := h.s.Sources(ctx)
	if err != nil {
		return nil, err
	}
	out := api.HolidaySources{DatasetUrl: DatasetPage, Files: make([]api.HolidaySource, 0, len(sources))}
	for _, src := range sources {
		out.Files = append(out.Files, api.HolidaySource{Year: src.Year, Title: src.Title, Url: src.URL})
	}
	return api.ListHolidaySources200JSONResponse(out), nil
}
