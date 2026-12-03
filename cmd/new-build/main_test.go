package main

import (
	"math"
	"testing"
	"time"
)

// Four neighbours sold at 30,000 kr/m², the subject at 36,000, and a plot
// sold for 10,000 kr/m² before the house now on it was built. The subject's
// benchmark must be the four neighbours alone: its own sale is the nearest
// and most similar of all, so leaving it in would pull the benchmark towards
// it, and the plot would drag it down.
func TestValuePostcodeLeavesOutTheSaleAndTheHouseBuiltAfterIt(t *testing.T) {
	when := time.Date(2020, 6, 1, 0, 0, 0, 0, time.UTC)
	r := func(addr string, kr int, built int, lon float64) row {
		return row{Address: addr, Price: kr * 100, SoldDate: when, SaleType: "Alm. Salg",
			Rooms: 5, Size: 100, BuildYear: built, Latitude: 55.7, Longitude: lon}
	}
	rows := []row{
		r("Subject 1", 36_000, 2019, 12.300),
		r("Plot 2", 10_000, 2022, 12.300),
		r("Nb 3", 30_000, 2019, 12.301),
		r("Nb 4", 30_000, 2019, 12.302),
		r("Nb 5", 30_000, 2019, 12.303),
		r("Nb 6", 30_000, 2019, 12.304),
		{Address: "Gift 7", Price: 1, SoldDate: when, SaleType: "Fam. Salg", Size: 100, BuildYear: 2019},
	}
	got, n := valuePostcode(2765, rows, 0, 0)
	if n != 6 {
		t.Fatalf("usable rows: %d, want 6 (the family sale dropped)", n)
	}
	for _, v := range got {
		switch v.home {
		case "2765|Subject 1":
			if want := math.Log(1.2); math.Abs(v.gap-want) > 1e-9 || v.age != 1 {
				t.Errorf("subject: gap %.4f age %d, want %.4f and 1", v.gap, v.age, want)
			}
		case "2765|Plot 2":
			if v.age != -2 {
				t.Errorf("plot: age %d, want -2", v.age)
			}
		}
	}
}

func TestPassRule(t *testing.T) {
	for _, c := range []struct {
		st   stat
		want bool
	}{
		{stat{n: 100, mean: 0.05, se: 0.01}, true},
		{stat{n: 100, mean: 0.02, se: 0.001}, false}, // sure, but too small
		{stat{n: 100, mean: 0.05, se: 0.03}, false},  // interval reaches 0
	} {
		if got := passes(c.st); got != c.want {
			t.Errorf("passes(%+v) = %v, want %v", c.st, got, c.want)
		}
	}
	// At spread 0.2 the steps are +0.086 for 4 and +0.176 for 5.
	if a := defaultAnswer(0.12, 0.2); a != 4 {
		t.Errorf("gap 0.12 at spread 0.2: answer %d, want 4", a)
	}
	if a := defaultAnswer(0.14, 0.2); a != 5 {
		t.Errorf("gap 0.14 at spread 0.2: answer %d, want 5", a)
	}
}
