package service

import "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"

// ShouldAllowAutoOrganize returns true only when classification role and confidence
// permit automatic rename/move without human confirmation.
func ShouldAllowAutoOrganize(plan RecognitionPlan) bool {
	if plan.Classification.Role == core.RoleUnknown || plan.Classification.Role == core.RoleAuxDir || plan.Classification.Role == core.RoleAuxFile {
		return false
	}
	return plan.Policy.AllowAutoOrganize
}
