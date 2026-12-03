package main

import (
	"math"
	"testing"
	"time"

	hjem "github.com/tpanum/hjem"
)

func day(year int) time.Time { return time.Date(year, 6, 1, 0, 0, 0, 0, time.UTC) }

// A neighbour sold in 2012 and again in 2022. The database holds only the
// 2022 sale, because that is the one Boliga's street list shows today. Seen
// from 2018 that sale has not happened, and the one the list showed then is
// on the home's record. Reading the database alone would leave the neighbour
// out of 2018 altogether.
func TestLatestBeforeReadsTheRecordWhenThereIsOne(t *testing.T) {
	stored := map[uint][]hjem.Sale{
		1: {{AddrID: 1, AmountDKK: 5_000_000, Date: day(2022)}},
		2: {{AddrID: 2, AmountDKK: 3_000_000, Date: day(2015)}},
	}
	cache := map[uint]history{
		1: {Sales: []histSale{{Date: day(2012), Price: 2_000_000}, {Date: day(2022), Price: 5_000_000}}},
	}

	got, ok := latestBefore(1, stored, cache, day(2018))
	if !ok || got.AmountDKK != 2_000_000 {
		t.Errorf("neighbour with a record, seen from 2018: %+v %v, want its 2012 sale", got, ok)
	}
	if _, ok := latestBefore(1, stored, cache, day(2012)); ok {
		t.Error("a sale on the cutoff day counts as not yet made")
	}
	// Without a record the database's sale is all there is.
	got, ok = latestBefore(2, stored, cache, day(2018))
	if !ok || got.AmountDKK != 3_000_000 {
		t.Errorf("neighbour without a record: %+v %v, want its stored sale", got, ok)
	}
	if _, ok := latestBefore(2, stored, cache, day(2014)); ok {
		t.Error("a stored sale after the cutoff was used")
	}
}

// Later gaps that are exactly 0.4 of the earlier ones, plus a constant, come
// back as a slope of 0.4 with no error, and a gap beyond the bound counts as
// the bound on both sides.
func TestRegressRecoversTheSlope(t *testing.T) {
	var pairs []pair
	for _, g := range []float64{-0.3, -0.1, 0, 0.2, 0.4} {
		pairs = append(pairs, pair{gapA: g, gapB: 0.02 + 0.4*g})
	}
	f := regress(pairs)
	if math.Abs(f.slope-0.4) > 1e-9 || math.Abs(f.icpt-0.02) > 1e-9 || f.se > 1e-9 {
		t.Errorf("fit = %+v, want slope 0.4, intercept 0.02, no error", f)
	}

	if got := clamp(-2); got != -hjem.MaxOwnGap {
		t.Errorf("clamp(-2) = %v, want %v", got, -hjem.MaxOwnGap)
	}
	if f := regress(pairs[:2]); f.slope != 0 {
		t.Errorf("two pairs gave a slope of %v; a line through two points is not a measurement", f.slope)
	}
}

func TestBetween(t *testing.T) {
	a, b := day(2012), day(2018)
	for year, want := range map[int]bool{0: false, 2012: false, 2013: true, 2018: true, 2019: false} {
		if got := between(year, a, b); got != want {
			t.Errorf("between(%d) = %v, want %v", year, got, want)
		}
	}
}
