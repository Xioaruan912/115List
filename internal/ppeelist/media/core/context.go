package core

// ClassifyContext provides zero-drive-request context for classifying a node.
type ClassifyContext struct {
	Space           MediaSpace
	Dir             string
	IsLibraryRoot   bool
	ParentRole      NodeRole
	ParentMediaType MediaType
	ParentID        int
	ParentTitle     string
	ParentOriginal  string
	ParentYear      int
	Siblings        []EntryInput
	ChildHints      []EntryInput
}
