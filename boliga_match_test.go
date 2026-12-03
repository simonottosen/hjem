package hjem

import (
	"bytes"
	"encoding/json"
	"log"
	"os"
	"strings"
	"testing"
)

// The summary line rests on one distinction, so the fixture contains both
// kinds of miss. Firhøj 78 is on a street we queried but far up it, which is
// Boliga answering a street query with the whole street; Egedalsvej 1, 3. tv
// stands on a building we hold, and a radius query returns every unit at a
// point, so nothing but a defect explains it not matching. Sale amounts play
// no part in matching and are left at zero.
func TestMatchSeparatesOutOfRadiusFromMismatch(t *testing.T) {
	floor, door := "2", "th"
	addrs := []*Address{
		{StreetName: "Firhøj", StreetNumber: "4"},
		{StreetName: "Firhøj", StreetNumber: "6"},
		{StreetName: "Egedalsvej", StreetNumber: "1", Floor: &floor, Door: &door},
	}

	sales := []BoligaSaleItem{
		clientSale("Firhøj 4", 0),                 // exact
		clientSale("Egedalsvej 1, 2. th", 0),      // exact
		clientSale("Egedalsvej 1,2. th", 0),       // normalized
		clientSale("Firhøj 78", 0),                // queried street, outside the radius
		clientSale("Karlslunde Parkvej 12", 0),    // street we never held
		clientSale("Egedalsvej 1, 3. tv", 0),      // building we hold, unit we do not
		{Addr: "Firhøj 6", SaleType: "Fam. Salg"}, // skipped before any matching
	}

	var logged bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(prev)

	result := matchSalesToAddrs(addrs, sales)

	if got := len(result[0]); got != 1 {
		t.Errorf("Firhøj 4: got %d sales, want 1", got)
	}
	if got := len(result[1]); got != 0 {
		t.Errorf("Firhøj 6: got %d sales, want 0", got)
	}
	if got := len(result[2]); got != 2 {
		t.Errorf("Egedalsvej 1, 2. th: got %d sales, want 2", got)
	}

	want := "matched 2 exact + 1 normalized = 3/7 sales (skipped 1 non-alm. salg, 2 outside the radius as expected, 1 unmatched at buildings inside it)"
	if !strings.Contains(logged.String(), want) {
		t.Errorf("summary does not separate the two buckets:\ngot:  %s\nwant substring: %s", logged.String(), want)
	}
	if !strings.Contains(logged.String(), "Egedalsvej 1, 3. tv") {
		t.Errorf("mismatch example missing from log:\n%s", logged.String())
	}
	for _, expected := range []string{"Firhøj 78", "Karlslunde Parkvej 12"} {
		if strings.Contains(logged.String(), expected) {
			t.Errorf("%q is outside the radius and must not be reported as unmatched:\n%s", expected, logged.String())
		}
	}
}

// DAR gives many houses an empty floor and door rather than none, and they are
// stored that way; such a house must still match the sale Boliga lists under
// the bare street and number.
func TestMatchTreatsBlankFloorAndDoorAsNone(t *testing.T) {
	blank, floor := "", "st"
	addrs := []*Address{
		{StreetName: "Glimvej", StreetNumber: "9", Floor: &blank, Door: &blank},
		{StreetName: "Glimvej", StreetNumber: "11", Floor: &floor, Door: &blank},
	}

	result := matchSalesToAddrs(addrs, []BoligaSaleItem{
		clientSale("Glimvej 9", 0),
		clientSale("Glimvej 11, st.", 0),
	})

	if got := len(result[0]); got != 1 {
		t.Errorf("Glimvej 9 with blank floor and door: got %d sales, want 1", got)
	}
	if got := len(result[1]); got != 1 {
		t.Errorf("Glimvej 11, st. with a blank door: got %d sales, want 1", got)
	}
}

// Boliga writes an address with a supplerende bynavn with the name appended,
// houses and flats alike. The fixture is Boliga's answer for Skovmose Alle,
// 3500, trimmed to six rows; the addresses are shaped as DAR stores them: one
// house with floor and door nil, two with them blank, and two flats with a
// floor and a blank door. Skovmose Alle 6 is not held, so its sale goes unused.
func TestMatchAcceptsSupplementaryTownName(t *testing.T) {
	raw, err := os.ReadFile("testdata/boliga_skovmose_alle_3500.json")
	if err != nil {
		t.Fatal(err)
	}
	var resp BoligaSalesResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		t.Fatal(err)
	}

	blank, st, first := "", "st", "1"
	addr := func(number string, floor, door *string, full string) *Address {
		return &Address{StreetName: "Skovmose Alle", StreetNumber: number, Floor: floor, Door: door,
			PostalCode: "3500", DawaID: full}
	}
	addrs := []*Address{
		addr("10", nil, nil, "Skovmose Alle 10, Hareskov, 3500 Værløse"),
		addr("52B", &blank, &blank, "Skovmose Alle 52B, Hareskov, 3500 Værløse"),
		addr("46", &st, &blank, "Skovmose Alle 46, st., Hareskov, 3500 Værløse"),
		addr("46", &first, &blank, "Skovmose Alle 46, 1., Hareskov, 3500 Værløse"),
		addr("54", &blank, &blank, "Skovmose Alle 54, Hareskov, 3500 Værløse"),
	}

	result := matchSalesToAddrs(addrs, resp.Sales)

	for i, want := range []string{
		"Skovmose Alle 10, Hareskov",
		"Skovmose Alle 52B, Hareskov",
		"Skovmose Alle 46, st., Hareskov",
		"Skovmose Alle 46, 1., Hareskov",
	} {
		if len(result[i]) != 1 || result[i][0].Addr != want {
			t.Errorf("%s: got %v, want the one sale at %q", addrs[i].DawaID, result[i], want)
		}
	}
	// Its only sale is a Fam. Salg.
	if got := len(result[4]); got != 0 {
		t.Errorf("Skovmose Alle 54: got %d sales, want 0", got)
	}
}

func TestSupplementaryTownName(t *testing.T) {
	first, th := "1", "th"
	tt := []struct {
		addr Address
		want string
	}{
		{Address{StreetName: "Skovmose Alle", StreetNumber: "10", PostalCode: "3500",
			DawaID: "Skovmose Alle 10, Hareskov, 3500 Værløse"}, "Hareskov"},
		{Address{StreetName: "Kongevejen", StreetNumber: "340", Floor: &first, Door: &th, PostalCode: "2840",
			DawaID: "Kongevejen 340, 1. th, Øverød, 2840 Holte"}, "Øverød"},
		{Address{StreetName: "Kongevejen", StreetNumber: "340", Floor: &first, PostalCode: "2840",
			DawaID: "Kongevejen 340, 1., Øverød, 2840 Holte"}, "Øverød"},
		{Address{StreetName: "Glimvej", StreetNumber: "9", PostalCode: "2840",
			DawaID: "Glimvej 9, 2840 Holte"}, ""},
		{Address{StreetName: "Glimvej", StreetNumber: "9", Floor: &first, Door: &th, PostalCode: "2840",
			DawaID: "Glimvej 9, 1. th, 2840 Holte"}, ""},
		// Not the shape of a designation: read nothing rather than a guess.
		{Address{StreetName: "Glimvej", StreetNumber: "9", PostalCode: "2840", DawaID: "Glimvej 9"}, ""},
	}
	for _, tc := range tt {
		if got := tc.addr.SupplementaryTownName(); got != tc.want {
			t.Errorf("SupplementaryTownName(%q) = %q, want %q", tc.addr.DawaID, got, tc.want)
		}
	}
}

func TestBuildingKeyIgnoresFloorAndDoor(t *testing.T) {
	tt := []struct {
		in  string
		out string
	}{
		{in: "Firhøj 4", out: "firhøj 4"},
		{in: "Firhøj 4, 2. th", out: "firhøj 4"},
		{in: "Firhøj 4 th", out: "firhøj 4"},
		{in: "Firhøj 4A, st. tv", out: "firhøj 4a"},
		{in: "Firhøj 78", out: "firhøj 78"},
		{in: "Skovmose Alle 46, st., Hareskov", out: "skovmose alle 46"},
	}

	for _, tc := range tt {
		if got := buildingKey(tc.in); got != tc.out {
			t.Errorf("buildingKey(%q) = %q, want %q", tc.in, got, tc.out)
		}
	}
}
