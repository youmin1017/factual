// Package apispec reads the API operations and their access rules from the
// OpenAPI spec. The server uses it for the per-operation access check.
package apispec

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"

	"factual/apps/api/internal/shared/roles"
)

// BaseURL prefixes every API route; it matches `servers` in openapi.yaml.
const BaseURL = "/api"

// Access says who may call an operation, from its `x-auth` extension.
type Access string

const (
	// Public operations need no session.
	Public Access = "public"
	// Authenticated operations need any logged-in user.
	Authenticated Access = "authenticated"
	// Permitted operations need a user whose instance role grants the
	// operation's Permission (`x-auth: permission:<name>`, ADR-131).
	Permitted Access = "permission"
	// Token operations take no session but an access token made for the
	// operation's Purpose (`x-auth: token:<purpose>`, ADR-241).
	Token Access = "token"
)

const (
	permissionPrefix = "permission:"
	tokenPrefix      = "token:"
)

// purposes are what access tokens for Token operations are made for; the
// connector's token opens /api/mcp only, which is not in the spec.
var purposes = map[string]bool{"phone": true}

// Operation is one API operation.
type Operation struct {
	Method string
	// Route is the echo path, e.g. /api/oidc-providers/:id.
	Route       string
	OperationID string
	Summary     string
	Access      Access
	// Permission is what the caller's instance role must grant, for
	// Permitted operations.
	Permission roles.Permission
	// Purpose is what the caller's access token must be made for, for Token
	// operations.
	Purpose string
	// Budget is the permission the caller's role in the budget of the path
	// must grant, from `x-budget: read | write | manage`; "" for operations
	// outside a budget.
	Budget string
}

// BudgetParam is the path parameter that names the budget of an operation
// with `x-budget`.
const BudgetParam = "budgetId"

var budgetPermissions = map[string]bool{"read": true, "write": true, "manage": true}

var pathParam = regexp.MustCompile(`\{([^}]+)\}`)

// Operations lists every operation in spec, sorted by route and method.
// Every operation must declare `x-auth`, so a forgotten declaration fails at
// startup instead of silently exposing or blocking an endpoint.
func Operations(spec *openapi3.T) ([]Operation, error) {
	var ops []Operation
	var errs []error
	for path, item := range spec.Paths.Map() {
		for method, op := range item.Operations() {
			access, permission, purpose, err := operationAccess(op)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s %s: %w", method, path, err))
				continue
			}
			budget, err := operationBudget(op, path, access)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s %s: %w", method, path, err))
				continue
			}
			ops = append(ops, Operation{
				Method:      method,
				Route:       BaseURL + pathParam.ReplaceAllString(path, ":$1"),
				OperationID: op.OperationID,
				Summary:     op.Summary,
				Access:      access,
				Permission:  permission,
				Purpose:     purpose,
				Budget:      budget,
			})
		}
	}
	sort.Slice(ops, func(i, j int) bool {
		if ops[i].Route != ops[j].Route {
			return ops[i].Route < ops[j].Route
		}
		return ops[i].Method < ops[j].Method
	})
	return ops, errors.Join(errs...)
}

// operationBudget reads `x-budget`. Paths with a budget id must declare it,
// so that no operation inside a budget skips the membership check.
func operationBudget(op *openapi3.Operation, path string, access Access) (string, error) {
	inBudget := strings.Contains(path, "{"+BudgetParam+"}")
	v, ok := op.Extensions["x-budget"]
	if !ok {
		if inBudget {
			return "", errors.New("has {budgetId} in its path but declares no x-budget")
		}
		return "", nil
	}
	p, _ := v.(string)
	switch {
	case !budgetPermissions[p]:
		return "", fmt.Errorf("x-budget must be read, write or manage, got %v", v)
	case !inBudget:
		return "", errors.New("declares x-budget but has no {budgetId} in its path")
	case access != Authenticated:
		return "", errors.New("x-budget needs x-auth: authenticated")
	}
	return p, nil
}

func operationAccess(op *openapi3.Operation) (Access, roles.Permission, string, error) {
	v, ok := op.Extensions["x-auth"]
	if !ok {
		return "", "", "", errors.New("declares no x-auth")
	}
	text, _ := v.(string)
	switch {
	case text == string(Public):
		return Public, "", "", nil
	case text == string(Authenticated):
		return Authenticated, "", "", nil
	case strings.HasPrefix(text, permissionPrefix):
		p := roles.Permission(strings.TrimPrefix(text, permissionPrefix))
		if !roles.Known(p) {
			return "", "", "", fmt.Errorf("x-auth names an unknown permission %q", p)
		}
		return Permitted, p, "", nil
	case strings.HasPrefix(text, tokenPrefix):
		p := strings.TrimPrefix(text, tokenPrefix)
		if !purposes[p] {
			return "", "", "", fmt.Errorf("x-auth names an unknown token purpose %q", p)
		}
		return Token, "", p, nil
	}
	return "", "", "", fmt.Errorf("x-auth must be public, authenticated, permission:<name> or token:<purpose>, got %v", v)
}
