package handles

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/search"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

type UpdateIndexReq struct {
	Paths    []string `json:"paths"`
	MaxDepth int      `json:"max_depth"`
	//IgnorePaths []string `json:"ignore_paths"`
}

func BuildIndex(c *gin.Context) {
	startIndex(c, UpdateIndexReq{Paths: []string{"/"}, MaxDepth: setting.GetInt(conf.MaxIndexDepth, 20)}, true)
}
func UpdateIndex(c *gin.Context) {
	var req UpdateIndexReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if len(req.Paths) == 0 {
		common.ErrorStrResp(c, "missing index paths", 400)
		return
	}
	startIndex(c, req, false)
}
func startIndex(c *gin.Context, req UpdateIndexReq, full bool) {
	run, err := search.BeginIndex()
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !full && !search.Config(c).AutoUpdate {
		run.Close()
		common.ErrorStrResp(c, "update is not supported for current index", 400)
		return
	}
	ignored := append([]string(nil), conf.SlicesMap[conf.IgnorePaths]...)
	go func() {
		defer run.Close()
		if err := run.Build(context.Background(), req.Paths, ignored, req.MaxDepth, full); err != nil {
			log.Errorf("build index error: %+v", err)
		}
	}()
	common.SuccessResp(c)
}

func StopIndex(c *gin.Context) {
	quit := search.Quit.Load()
	if quit == nil {
		common.ErrorStrResp(c, "index is not running", 400)
		return
	}
	select {
	case *quit <- struct{}{}:
	default:
	}
	common.SuccessResp(c)
}

func ClearIndex(c *gin.Context) {
	run, err := search.BeginIndex()
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	defer run.Close()
	if err = search.Clear(c); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	search.WriteProgress(&model.IndexProgress{
		ObjCount:     0,
		IsDone:       true,
		LastDoneTime: nil,
		Error:        "",
	})
	common.SuccessResp(c)
}

func GetProgress(c *gin.Context) {
	progress, err := search.Progress()
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, progress)
}
