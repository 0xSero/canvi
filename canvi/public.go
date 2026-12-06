package main

// The public server. It is a second listener with nothing in common with the
// first but the store: it knows no one, reads no identity header, and has no
// route that writes. All it does is show the artifacts their owners made
// public, to anyone who has the link:
//
//	/p/<id>            a small viewer (static) that frames the page
//	/p/<id>/c/...      the current version's files, sandboxed as everywhere
//	/p/<id>/info       title, kind, version and file list
//	/p/<id>/d/...      the page's own documents (a sheet's rows, a board's shapes)
//	/p/<id>/dl         a plain page as the HTML it was written in
//	/_/<file>          four files of the look and the runtime
//
// An artifact that is not public answers exactly as one that does not exist.
// Comments, history, who it is shared with, who wrote what and where its agent
// runs are never served here.

import (
	"io/fs"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

// What of web/ the public server hands out; the shell and its styles are not in it.
var publicFiles = map[string]bool{"rt.js": true, "kit.css": true, "hanken.woff2": true, "pub.js": true}

type publicDoc struct {
	ID   string `json:"id"`
	V    int    `json:"v"`
	Data any    `json:"data"`
}

func (sv *Server) PublicHandler() http.Handler {
	mux := http.NewServeMux()
	web, _ := fs.Sub(assets, "web")
	// shown wraps a handler with the one question this server asks.
	shown := func(h func(http.ResponseWriter, *http.Request, *Meta, map[string]File)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			m, err := sv.st.Meta(r.PathValue("id"))
			if err != nil || !m.Public || m.Type == "type" || m.Head == 0 {
				http.Error(w, "not found", 404)
				return
			}
			files, _, err := sv.st.Files(m.ID, m.Head)
			if err != nil {
				http.Error(w, "not found", 404)
				return
			}
			h(w, r, m, files)
		}
	}
	mux.HandleFunc("GET /p/{id}", shown(func(w http.ResponseWriter, r *http.Request, _ *Meta, _ map[string]File) {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		http.ServeFileFS(w, r, web, "pub.html")
	}))
	mux.HandleFunc("GET /p/{id}/info", shown(func(w http.ResponseWriter, r *http.Request, m *Meta, files map[string]File) {
		_, caps, _ := sv.st.Files(m.ID, m.Head) // again, for what the version declared
		if caps == nil {
			caps = []string{}
		}
		ok(w, map[string]any{"id": m.ID, "title": m.Title, "type": m.Type, "version": m.Head, "caps": caps, "files": files})
	}))
	mux.HandleFunc("GET /p/{id}/c/{path...}", shown(func(w http.ResponseWriter, r *http.Request, m *Meta, files map[string]File) {
		sv.page(w, r, m, files, r.PathValue("path"), sv.pub, sv.pub+"/p/"+m.ID+"/c/")
	}))
	mux.HandleFunc("GET /p/{id}/dl", shown(func(w http.ResponseWriter, r *http.Request, m *Meta, files map[string]File) {
		b, err := os.ReadFile(sv.st.BlobPath(files["index.html"].Hash))
		if m.Type != "" || err != nil { // a typed artifact's index.html is its editor, not its content
			http.Error(w, "not found", 404)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment")
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
		w.Write(b)
	}))
	// A page's documents are part of what it shows. The system's collections
	// (comments, which carry logins) and each person's own are not.
	mux.HandleFunc("GET /p/{id}/d/{path...}", shown(func(w http.ResponseWriter, r *http.Request, m *Meta, _ map[string]File) {
		raw := r.PathValue("path")
		p, valid := safePath(strings.TrimSuffix(raw, "/"))
		if seg, _, _ := strings.Cut(p, "/"); !valid || seg == "users" || strings.HasPrefix(seg, "_") {
			http.Error(w, "not found", 404)
			return
		}
		bare := func(d *Doc) publicDoc { return publicDoc{d.ID, d.V, d.Data} } // without who wrote it, or when
		if strings.HasSuffix(raw, "/") {
			out := []publicDoc{}
			for _, d := range sv.st.ListDocs(m.ID, p) {
				out = append(out, bare(d))
			}
			ok(w, out)
			return
		}
		d, err := sv.st.GetDoc(m.ID, p)
		if err != nil {
			http.Error(w, "not found", 404)
			return
		}
		ok(w, bare(d))
	}))
	mux.HandleFunc("GET /_/{name}", func(w http.ResponseWriter, r *http.Request) {
		if !publicFiles[r.PathValue("name")] {
			http.Error(w, "not found", 404)
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", "*") // a page with no origin loads its runtime and its look from here
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", `"`+build+`"`)
		http.ServeFileFS(w, r, web, r.PathValue("name"))
	})

	_, host, _ := strings.Cut(sv.pub, "://")
	busy := make(chan struct{}, 64) // how many answers are being written at once; the rest are told to come back
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Robots-Tag", "noindex, nofollow") // a link is told to people, not found by search
		h.Set("Cache-Control", "no-store")         // what stops being public stops being shown
		if strings.HasPrefix(sv.pub, "https://") {
			h.Set("Strict-Transport-Security", "max-age=31536000") // a browser that came once never asks in the clear again
		}
		if r.Host != host && r.Host != sv.padr {
			http.Error(w, "unknown host", http.StatusMisdirectedRequest)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "this server only shows", http.StatusMethodNotAllowed)
			return
		}
		select {
		case busy <- struct{}{}:
			defer func() { <-busy }()
		default:
			h.Set("Retry-After", "2")
			http.Error(w, "busy", http.StatusServiceUnavailable)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// servePublic runs the public server. It trusts nothing a request says, so it
// may listen anywhere; a body is never read, and nothing is slow by design, so
// every deadline is short.
func (sv *Server) servePublic() error {
	if _, _, err := net.SplitHostPort(sv.padr); err != nil {
		return err
	}
	return (&http.Server{Addr: sv.padr, Handler: sv.PublicHandler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 2 * time.Minute, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10}).ListenAndServe()
}
