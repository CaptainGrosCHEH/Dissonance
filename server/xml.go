package main

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"strings"
)

// Elem is a small namespace-aware XML tree used for stanzas.
type Elem struct {
	Name     string
	NS       string
	Attrs    []Attr
	Children []*Elem
	Text     string
}

type Attr struct{ K, V string }

const xmlNSURL = "http://www.w3.org/XML/1998/namespace"

func E(name, ns string, attrs ...string) *Elem {
	e := &Elem{Name: name, NS: ns}
	for i := 0; i+1 < len(attrs); i += 2 {
		if attrs[i+1] != "" {
			e.SetAttr(attrs[i], attrs[i+1])
		}
	}
	return e
}

func (e *Elem) Attr(k string) string {
	for _, a := range e.Attrs {
		if a.K == k {
			return a.V
		}
	}
	return ""
}

func (e *Elem) SetAttr(k, v string) *Elem {
	for i := range e.Attrs {
		if e.Attrs[i].K == k {
			e.Attrs[i].V = v
			return e
		}
	}
	e.Attrs = append(e.Attrs, Attr{k, v})
	return e
}

func (e *Elem) DelAttr(k string) *Elem {
	out := e.Attrs[:0]
	for _, a := range e.Attrs {
		if a.K != k {
			out = append(out, a)
		}
	}
	e.Attrs = out
	return e
}

func (e *Elem) Add(c ...*Elem) *Elem {
	for _, x := range c {
		if x != nil {
			e.Children = append(e.Children, x)
		}
	}
	return e
}

func (e *Elem) T(text string) *Elem { e.Text = text; return e }

// Child returns the first child with the given name (and namespace if ns != "").
func (e *Elem) Child(name, ns string) *Elem {
	for _, c := range e.Children {
		if c.Name == name && (ns == "" || c.NS == ns) {
			return c
		}
	}
	return nil
}

func (e *Elem) ChildNS(ns string) *Elem {
	for _, c := range e.Children {
		if c.NS == ns {
			return c
		}
	}
	return nil
}

func (e *Elem) ChildText(name, ns string) string {
	if c := e.Child(name, ns); c != nil {
		return c.Text
	}
	return ""
}

func (e *Elem) RemoveChildren(name, ns string) {
	out := e.Children[:0]
	for _, c := range e.Children {
		if !(c.Name == name && (ns == "" || c.NS == ns)) {
			out = append(out, c)
		}
	}
	e.Children = out
}

func (e *Elem) Copy() *Elem {
	n := &Elem{Name: e.Name, NS: e.NS, Text: e.Text}
	n.Attrs = append([]Attr(nil), e.Attrs...)
	for _, c := range e.Children {
		n.Children = append(n.Children, c.Copy())
	}
	return n
}

var errNoRoot = errors.New("no root element")

// maxDepth: nesting allowed in a stanza (real ones stay under 15 levels).
const maxDepth = 64

func ParseElem(data []byte) (*Elem, error) {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.Strict = true
	var stack []*Elem
	var root *Elem
	for {
		tok, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			el := &Elem{Name: t.Name.Local, NS: t.Name.Space}
			for _, a := range t.Attr {
				if a.Name.Space == "xmlns" || (a.Name.Space == "" && a.Name.Local == "xmlns") {
					continue
				}
				k := a.Name.Local
				if a.Name.Space == xmlNSURL || a.Name.Space == "xml" {
					k = "xml:" + k
				}
				el.Attrs = append(el.Attrs, Attr{k, a.Value})
			}
			if len(stack) > 0 {
				p := stack[len(stack)-1]
				p.Children = append(p.Children, el)
			} else if root == nil {
				root = el
			} else {
				return nil, errors.New("multiple root elements")
			}
			stack = append(stack, el)
			if len(stack) > maxDepth {
				return nil, errors.New("éléments trop imbriqués")
			}
		case xml.EndElement:
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if len(stack) > 0 {
				stack[len(stack)-1].Text += string(t)
			}
		case xml.Directive:
			return nil, errors.New("directives are not allowed")
		}
	}
	if root == nil {
		return nil, errNoRoot
	}
	return root, nil
}

func escAttr(b *strings.Builder, s string) {
	// fast path: most values need no escaping at all
	clean := true
	for i := 0; i < len(s); i++ {
		if c := s[i]; c == '&' || c == '<' || c == '>' || c == '"' || c == '\'' || c == '\r' || c == '\n' || c == '\t' || c < 0x20 {
			clean = false
			break
		}
	}
	if clean {
		b.WriteString(s)
		return
	}
	var buf bytes.Buffer
	xml.EscapeText(&buf, []byte(s))
	b.Write(buf.Bytes())
}

func (e *Elem) String() string {
	var b strings.Builder
	e.write(&b, "")
	return b.String()
}

func (e *Elem) write(b *strings.Builder, parentNS string) {
	b.WriteByte('<')
	b.WriteString(e.Name)
	if e.NS != parentNS {
		b.WriteString(` xmlns="`)
		escAttr(b, e.NS)
		b.WriteByte('"')
	}
	for _, a := range e.Attrs {
		b.WriteByte(' ')
		b.WriteString(a.K)
		b.WriteString(`="`)
		escAttr(b, a.V)
		b.WriteByte('"')
	}
	text := e.Text
	if len(e.Children) > 0 && strings.TrimSpace(text) == "" {
		text = ""
	}
	if text == "" && len(e.Children) == 0 {
		b.WriteString("/>")
		return
	}
	b.WriteByte('>')
	escAttr(b, text)
	for _, c := range e.Children {
		c.write(b, e.NS)
	}
	b.WriteString("</")
	b.WriteString(e.Name)
	b.WriteByte('>')
}
