package documentary

import "testing"

func TestDocumentaryParse(t *testing.T) {
	single := Parse("徒手攀岩 (2018)")
	if single.IsSeries {
		t.Fatal("expected single documentary film")
	}
	docSeries := Parse("地球脉动 第三季 (2023)")
	if !docSeries.IsSeries || docSeries.Season != 3 {
		t.Fatalf("expected docuseries season 3, got %+v", docSeries)
	}
}
