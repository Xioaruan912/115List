package service

import (
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// RecognitionPlan summarizes the classification and operational policy for one node.
type RecognitionPlan struct {
	Classification classifier.Classification
	Policy         core.ActionPolicy
}

// PlanRecognition runs the unified classifier and derives its operational policy.
func PlanRecognition(ctx core.ClassifyContext, entry core.EntryInput) RecognitionPlan {
	cls := classifier.Classify(ctx, entry)
	return RecognitionPlan{
		Classification: cls,
		Policy:         core.PolicyFor(cls.Role, cls.Confidence),
	}
}
