package ledger

import "testing"

func TestPhoneText(t *testing.T) {
	for _, tc := range []struct{ body, app, title, text string }{
		{"玉山銀行\n消費通知\n消費 NT$350", "玉山銀行", "消費通知", "消費 NT$350"},
		// Nothing is escaped, and the text keeps its own lines.
		{"LINE Pay\r\n付款\r\n「全聯」\r\n{\"a\": 1}\\", "LINE Pay", "付款", "「全聯」\n{\"a\": 1}\\"},
		// A part the phone left empty keeps its line.
		{"\n\n消費 NT$350", "", "", "消費 NT$350"},
		{"玉山銀行\n消費 NT$350", "玉山銀行", "消費 NT$350", ""},
		// One line alone is the text.
		{"消費 NT$350", "", "", "消費 NT$350"},
		{"玉山\x00銀行\n\xff\n x ", "玉山銀行", "�", "x"},
	} {
		in := phoneText(tc.body)
		if app, title, text := phoneField(in.App), phoneField(in.Title), phoneField(in.Text); app != tc.app || title != tc.title || text != tc.text {
			t.Errorf("%q = %q, %q, %q", tc.body, app, title, text)
		}
	}
}
