# UE5 Modular Gameplay：从一个动态组件追踪功能接入流程

假设战士和法师需要在竞速玩法中获得冲刺功能：玩法开启前已存在的角色能接入，后来出生的角色也能接入，退出玩法后可以撤销持续功能，而且不必分别修改两个角色蓝图。

本文沿着 **DashFeature 的配置 → 请求 → 组件实例 → 初始化数据 → 输入与网络 → 退出清理** 展开。DashFeature 是教学案例，不是 Lyra 自带功能；先用日志组件验证接入，再增加实际冲刺和外部依赖。

> 本文中的 UE 指 Unreal Engine（虚幻引擎），UE5 指其第 5 代。
>
> 验证范围：沿用原文的 Epic 官方资料与 UE 5.8 Application Programming Interface（API，应用程序编程接口）线索；本文重组未进行本地 UE 编译、Play In Editor（PIE，编辑器内运行）或打包验证。示例、结构模板和实验预期不等于已验证的生产实现。在线文档默认版本会变化，落地以项目实际引擎头文件为准。

## 阅读路线与图解约定

第一次阅读按正文顺序推进；只解决当前问题时，通过下面的目录跳转。完整代码和类型清单放在附录，避免打断主线。图中的箭头含义在相邻文字中说明；“等待”表示返回后由事件唤醒，不是阻塞游戏线程。

## 目录

- [[#先让一个功能出现在角色上]]
- [[#从配置追到组件创建]]
- [[#组件为什么能存在，又为什么会消失]]
- [[#组件已经存在，为什么还不能用]]
- [[#不添加组件，也能扩展角色吗]]
- [[#功能本身如何加载和停用]]
- [[#换成多人游戏后哪里不同]]
- [[#回到 Lyra，看真实工程如何组织]]
- [[#从编辑器走到打包运行]]
- [[#沿实验现象排错与验证]]
- [[#附录：概念边界与类型定位]]
- [[#附录：接入步骤与完整代码]]
- [[#附录：版本核对、API 与参考资料]]

---

## 先让一个功能出现在角色上

我们先不研究全部插件类型。沿用开头的竞速需求，先把“功能接入”与“冲刺动作实现”分开验证。

第一步先不实现冲刺动作，只让测试组件打印 BeginPlay / EndPlay。我们要观察的是：**没有在角色 Components 面板预置的组件，如何随 Feature 激活而出现？**这样能把“注入失败”和“冲刺逻辑有问题”分开定位。

下面的最小实验把创建、配置、Receiver 接入和验收放在一起。需要逐项检查编辑器设置或切换到 C++ 时，再查看 [[#附录：接入步骤与完整代码]]。

### 实验 A：先用蓝图验证注入，不急着做冲刺

**目的：**只验证 Game Feature Plugin（GFP，游戏功能插件）→ Action → Receiver → Component 这条链。不引入 Gameplay Ability System（GAS，游戏能力系统）、Init State 或网络复制，出错时容易确定是哪一层。

准备以下对象，括号内是建议的资产路径。资产名中的 `BP_` 是 Blueprint（BP，蓝图）的命名前缀；GameFeatureData（GFD，游戏功能数据资产）保存该功能的 Action 配置：

| 对象 | 位置 | 用途 |
|---|---|---|
| BP_DashTestCharacter | 主工程 `/Game/Tests/` | 普通 Character，主动注册 Receiver |
| L_DashTest | 主工程 `/Game/Tests/` | 放置一个测试角色即可，不要求先有输入控制 |
| DashFeature | `/DashFeature/DashFeature` | GameFeatureData |
| BP_DashFeatureComponent | `/DashFeature/Components/` | 蓝图 ActorComponent，打印生命周期日志 |

步骤：

1. 创建 Content Only GFP。这里 `/DashFeature/` 是虚拟内容挂载路径，不是磁盘的 `/Game/Plugins/`。
2. 在 BP_DashTestCharacter 的 BeginPlay 获取 GameInstance，再获取 GameFrameworkComponentManager，验证非空后 `Add Receiver(Self)`；EndPlay 从同一 GameInstance 获取 Manager，非空则 `Remove Receiver(Self)`。若父类已接入 Receiver，不再重复添加。
3. 创建 BP_DashFeatureComponent。BeginPlay 打印 `Dash Attached + Owner Display Name`，EndPlay 打印 `Dash Detached + Owner Display Name`；勾选 Print to Log。关闭 Tick，关闭组件复制。
4. 在 GFD 中添加 Add Components，Actor Class 指向 BP_DashTestCharacter，Component Class 指向 BP_DashFeatureComponent，实验中 Client/Server 均开启，Flags 使用 AddUnique。
5. **不要再把 BP_DashFeatureComponent 手工放进角色 Components 面板。**否则不能证明它是由 Feature 注入的。
6. 将插件目标设为 Active，再运行单人 PIE。选中运行中的 Actor，检查组件树和日志，预期只有一份组件。
7. 使用当前版本的 Game Feature 状态面板切到 Loaded（不是停止 PIE），观察组件移除；再 Active，确认恢复且没有重复。若该版本不支持 PIE 中从面板切换，使用[[#动态激活 API]] API 的项目调试入口，不要把重启 PIE 当成运行时停用测试。
8. 保持 Active，再 Spawn 第二个测试角色，两个角色都应具有组件。反过来先让插件停在 Loaded，Spawn 角色后再 Active，检查既有 Actor 被补接入。

```mermaid
flowchart LR
    G["GFD 的 Add Components"] --> M["ComponentManager 的类级请求"]
    A["BP_DashTestCharacter 注册 Receiver"] --> M
    M --> C["新建 BP_DashFeatureComponent"]
    C --> L["BeginPlay：Dash Attached"]
    R["停用 Feature，释放请求"] --> D["移除组件"]
    D --> E["EndPlay：Dash Detached"]
```

**验收结果而非实测日志：**一次激活只应对应每个目标 Actor 的一次组件 BeginPlay；一次停用应看到对应 EndPlay。不要以“角色还能移动”判断 Feature 是否工作，因为角色本身的移动可能与此组件无关。

---

## 从配置追到组件创建

最小实验提出了一个问题：GFD 只配置了两个类，没有填写 Character_01、Character_02 的引用，为什么能够处理多个角色？因为配置保存的是**Actor 类型到组件类型的规则**，而运行时操作的是具体 Actor 和组件实例。

### 谁保存配置，谁提出请求，谁创建实例

| 所在位置 | 输入或保存的数据 | 这一层的工作 | 交给下一层的内容 |
|---|---|---|---|
| GameFeatureData 中的 Add Components | ActorClass、ComponentClass、端侧选项、Flags | 保存功能配置 | 激活时可读取的配置项 |
| Add Components Action | 配置项与激活上下文 | 向适用的 Component Manager 提交请求，并保存 Handle | 类级组件请求 |
| 目标 GameInstance 的 Component Manager | 请求与目标 Actor 的接入 | 匹配并管理动态组件 | 目标 Actor 上的组件实例 |
| 组件生命周期 | Owner、配置和外部依赖 | 执行该功能自己的初始化 | 可用功能，或等待条件到齐 |

```mermaid
flowchart TD
    A["GFD 配置：ActorClass / ComponentClass"] --> B["Action：激活时提交请求"]
    B --> C["适用 GameInstance 的 ComponentManager"]
    D["角色：登记 Receiver"] --> C
    C --> E["匹配类型并创建组件实例"]
    E --> F["组件进入自己的初始化流程"]
```

这是职责与数据传递图，不是完整源码调用栈，省略了资源加载、World 过滤等步骤。**Receiver 登记不指定冲刺组件；具体添加什么由功能侧决定。**角色因此不必为每个可选功能包含一个具体组件头文件。

先看角色在哪里登记，再看配置匹配哪类角色，最后研究谁先出现以及请求如何保存。

### Receiver 注册的最佳生命周期

官方概览页的简化示例曾在 `BeginPlay` 中调用 `AddReceiver`，而 Component Manager 专页建议：

- `PreInitializeComponents`：`AddGameFrameworkComponentReceiver`
- `EndPlay`：`RemoveGameFrameworkComponentReceiver`

项目实践建议采用后一组对称生命周期。原因是它注册更早，动态组件有机会参与正常组件初始化；同时 `EndPlay` 能明确移除并触发清理。详见 [Game Framework Component Manager](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-framework-component-manager-in-unreal-engine)。

```cpp
// MyExtensibleCharacter.cpp
#include "Components/GameFrameworkComponentManager.h"

void AMyExtensibleCharacter::PreInitializeComponents()
{
    Super::PreInitializeComponents();
    UGameFrameworkComponentManager::AddGameFrameworkComponentReceiver(this);
}

void AMyExtensibleCharacter::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
    UGameFrameworkComponentManager::RemoveGameFrameworkComponentReceiver(this);
    Super::EndPlay(EndPlayReason);
}
```

注意：

- 必须调用 `Super`。
- Add/Remove 必须对称；否则 PIE、Travel、Actor 重生和 Feature 重激活时容易留下错误状态。
- 如果 Class Default Object（CDO，类默认对象）或编辑器预览 World 不应接入，使用 API 的 `bAddOnlyInGameWorlds` 选项或静态辅助函数默认策略。
- 不要在构造函数中依赖 GameInstance Subsystem，此时 World/GameInstance 往往尚未建立。

### Actor Class 匹配

- 请求针对一个 Receiver 基类，派生类实例可匹配。
- 官方明确说明把 `AActor` **本身**作为 `Add Components` 的 Actor Class 不受支持，该配置项会被忽略；不是说它的子类不能用，例如 `ACharacter`、自定义的 `AChestActor` 都可以作为目标类。
- 应使用满足需求的**最窄公共父类**：能覆盖所有目标类型，又尽量不包含无关类型的父类。Actor Class 匹配的是**该类及其子类**，不是只匹配该类本身。
- 多个目标类没有合适公共父类时，配置多条 Entry，不要上提到 `AActor`。

**例子：只给战士和法师添加冲刺组件。**

```text
AActor                         ← 不能直接选这一层
├─ ACharacter                  ← 范围太宽，还包括敌人
│  ├─ AMyPlayerCharacter        ← 本需求的最窄公共父类
│  │  ├─ AWarriorCharacter     战士
│  │  └─ AMageCharacter        法师
│  └─ AEnemyCharacter          敌人
└─ AChestActor                 宝箱
```

配置 `Actor Class = AMyPlayerCharacter`、`Component Class = UDashComponent`，就能匹配战士和法师，而不匹配敌人和宝箱。只选 `AWarriorCharacter` 会漏掉法师；选 `ACharacter` 则会把敌人也纳入范围。以后新增的玩家子类也会被匹配，如果不希望如此，应分别配置需要冲刺的具体类。

如果要给**玩家和宝箱**添加交互提示组件，它们没有合适的窄公共父类，就配置两条 Entry：`AMyPlayerCharacter → UInteractionHintComponent` 和 `AChestActor → UInteractionHintComponent`，不要改选 `AActor`。

> 类型匹配只是条件之一：目标 Actor 仍需正确注册为 Receiver，并满足客户端/服务器等创建条件，组件才会实际加入。

### 时间顺序无关性

请求先到与 Actor 先到都应能完成接入；下面用同一张时序图对比两种顺序。这里的“顺序无关”不表示外部依赖已到齐，也不指定某个版本的内部扫描容器。

### 两种到达顺序为什么都能处理

```mermaid
sequenceDiagram
    participant F as 功能持有者
    participant M as ComponentManager
    participant A as Receiver Actor
    alt 功能先到
        F->>M: AddComponentRequest
        M-->>F: 返回 Handle，由 F 保存
        A->>M: 随后 AddReceiver
        M->>A: 匹配请求并创建组件
    else Actor 先到
        A->>M: AddReceiver
        F->>M: 随后 AddComponentRequest
        M->>A: 处理匹配的既有 Actor
        M-->>F: 返回 Handle，由 F 保存
    end
```

**图解重点：**“先后顺序无关”只表示两个入口能互相补齐，不表示组件的 BeginPlay、网络数据和外部系统也同时就绪。组件创建完成之后，仍可能需要[[#组件已经存在，为什么还不能用]]的初始化协调。

### 管理器内部维护什么

从公开 API 和数据结构可将其理解为四张核心索引：

- Receiver Class → 需要创建的 Component Class 请求集合。
- Receiver Class → Extension Handler 集合。
- Component Class → 由管理器创建的实例集合。
- Actor → 多个 Feature 的 Implementer、当前 Init State 和委托。

组件请求是**引用计数**的。同一 Actor Class + Component Class 被多方请求时，不会因为其中一方撤销就过早移除；最后一个请求释放后才移除对应动态组件。官方 API 对这一点有明确说明：[UGameFrameworkComponentManager](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponentManager)。

### `AddComponentRequest`

直接 C++ 请求的基本模式：

```cpp
TSharedPtr<FComponentRequestHandle> ComponentRequestHandle;

void UMyRuntimeFeatureOwner::Activate(UGameInstance* GameInstance)
{
    if (UGameFrameworkComponentManager* Manager =
        GameInstance->GetSubsystem<UGameFrameworkComponentManager>())
    {
        ComponentRequestHandle = Manager->AddComponentRequest(
            AMyExtensibleCharacter::StaticClass(),
            UMyFeatureComponent::StaticClass(),
            EGameFrameworkAddComponentFlags::AddUnique);
    }
}

void UMyRuntimeFeatureOwner::Deactivate()
{
    // 最后一个相同请求释放后，管理器创建的组件会被移除。
    ComponentRequestHandle.Reset();
}
```

生产代码中 Handle 通常按 `GameInstance`、激活上下文或 World 分组保存，不能仅保存一个全局 Handle，否则多 PIE/多 World 时容易相互覆盖。

### Addition Flags

`EGameFrameworkAddComponentFlags`：

| 标记 | 含义 |
|---|---|
| `None` | 不做额外去重规则，每次按请求策略创建 |
| `AddUnique` | Actor 上已经存在完全相同的 `ComponentClass` 时不再添加 |
| `AddIfNotChild` | Actor 上已有该类的派生组件时也不添加 |
| `UseAutoGeneratedName` | 使用自动生成的实例名，避免固定类名导致组件回收/重用问题 |

`AddUnique` 与 `AddIfNotChild` 的差别很重要：若 Actor 上已经有 `UMyAdvancedHealthComponent : UMyHealthComponent`，请求 `UMyHealthComponent` 时，`AddIfNotChild` 可避免再创建一个基础版本。官方枚举说明见 [EGameFrameworkAddComponentFlags](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/EGameFrameworkAddComponentFlags)。

### 四层架构

```mermaid
flowchart TB
    subgraph L1["功能交付层"]
        GFP["Game Feature Plugin"]
        GFD["UGameFeatureData\nActions + Primary Asset Scan"]
        GFP --> GFD
    end

    subgraph L2["功能生命周期层（Engine 级）"]
        GFS["UGameFeaturesSubsystem\nUEngineSubsystem"]
        SM["每个插件的状态机\nInstalled / Registered / Loaded / Active"]
        GFS --> SM
    end

    subgraph L3["Gameplay 扩展层（GameInstance 级）"]
        GFCM["UGameFrameworkComponentManager\nUGameInstanceSubsystem"]
        REQ["Component Requests"]
        EVT["Extension Handlers / Events"]
        INIT["Actor Feature Init States"]
        GFCM --> REQ
        GFCM --> EVT
        GFCM --> INIT
    end

    subgraph L4["游戏对象层"]
        ACTOR["Receiver Actor"]
        COMP["动态 Feature Component"]
        ACTOR --> COMP
    end

    GFD --> GFS
    SM -->|"激活 Actions"| GFCM
    ACTOR -->|"AddReceiver / RemoveReceiver"| GFCM
    GFCM -->|"创建 / 移除"| COMP
```

### 两个 Subsystem 为什么层级不同

- `UGameFeaturesSubsystem` 是 `UEngineSubsystem`：面向整个引擎进程管理 Feature Plugin 状态和插件 Uniform Resource Locator（URL，统一资源定位符）。
- `UGameFrameworkComponentManager` 是 `UGameInstanceSubsystem`：每个 GameInstance 都有自己的 Receiver、请求、Actor Feature 状态和 World 上下文，适合 PIE 多实例与客户端/服务器隔离。

因此自定义 Action 必须谨慎处理：**插件激活是 Engine 级概念，但具体组件注入通常要落到一个或多个 GameInstance/World**。

### 一张图分清 Engine、GameInstance、World 和 Actor

```mermaid
flowchart TB
    E["同一个编辑器进程：Engine / GameFeaturesSubsystem"]
    E --> G1["PIE 实例 A：GameInstance / ComponentManager"]
    E --> G2["PIE 实例 B：GameInstance / ComponentManager"]
    G1 --> W1["当前 World A"]
    G2 --> W2["当前 World B"]
    W1 --> A1["Actor A：自己的组件与 Feature 状态"]
    W2 --> A2["Actor B：自己的组件与 Feature 状态"]
    G1 -.-> W3["Travel 后的新 World A"]
```

这是**作用域示意**，不是全部 UObject Outer 关系。单进程 PIE 可能共享 Engine，但不是共享同一个 Component Manager；多进程测试则连 Engine 都分开。Travel 中 GameInstance 可继续存在，具体 World 和 Actor 则需要分别处理；无缝旅行还可能保留部分 Actor，不能一律假设全部重建。

`FGameFeatureStateChangeContext` 表示“本次变化应该作用到哪些上下文”，不是 Actor、World 或 GameInstance 的别名。默认 Context 可适用于多个 World；应使用其匹配接口过滤，再在正确作用域保存请求。参见 [Context API](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/FGameFeatureStateChangeContext)。

---

## 组件为什么能存在，又为什么会消失

组件出现以后，最容易误解的是：AddComponentRequest 已经执行完，返回值是否可以丢弃？这里的 Handle 不是“创建成功的回执”，而是维持请求存活的对象。

请求者持有 Handle → Handle 维持类级请求 → Manager 管理匹配 Actor 上的组件。

如果组件刚出现就消失，先检查请求是否随局部变量一起结束，而不是先在组件 BeginPlay 里增加 Delay。下面用两个请求者的操作顺序区分“共享同一个 Handle”和“分别提出两次请求”。

### 两层引用计数：不要把 Handle 当成组件指针

以下实验假设同一 Manager、相同 ActorClass/ComponentClass、相同 Flags，并且 Actor 上没有预先创建的该组件：

| 操作 | 逻辑请求数量 | 组件结果 |
|---|---:|---|
| A 调用一次 AddComponentRequest | 1 | 创建一份受管理组件 |
| 将 A 的返回值复制给 A2 | 1 | 只是同一个 Handle 多一个共享指针 |
| B 再调用一次 AddComponentRequest | 2 | 同一类对不因此新增第二份组件 |
| A.Reset，但 A2 仍持有 | 2 | A 的 Handle 尚未析构 |
| A2.Reset | 1 | A 请求撤销，B 仍需要组件 |
| B.Reset | 0 | 移除对应受管理组件 |

```mermaid
flowchart LR
    A["A 与 A2：共享指针"] --> H1["同一个 Handle A"]
    B["B：共享指针"] --> H2["另一个 Handle B"]
    H1 --> R["同一个类对：逻辑请求计数 2"]
    H2 --> R
    R --> C["匹配 Actor 上的一份受管理组件"]
```

共享指针负责 Handle 存活；Manager 的计数负责相同类对的请求存活。这个例子不应外推到“不同父类请求刚好命中同一个 Actor”或“相同类对却使用不同 Flags”的情形，这些组合需按目标版本验证。参见 [Manager 的请求计数说明](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponentManager?lang=en-US)。

### 预置组件、注入组件和外部副作用不是同一份所有权

- **预置组件**：构造函数或蓝图中已创建；去重策略跳过注入，不代表 Feature 获得了销毁它的权利。
- **受管理的动态组件**：由 Component Manager 创建并跟踪，其移除与请求/Receiver 生命周期相关。
- **组件的外部副作用**：输入绑定、委托、Widget、能力授予、异步任务；不会因为一个 C++ 成员置空就自动全部撤销。

若 Actor 先 EndPlay，Actor 侧实例会清理，但功能持有者可以仍持有类级请求，之后出生的新 Actor 仍可获得组件。因此不要把“某个 Actor 消失”误解为“整个 Feature 已停用”。反过来，外部系统也不应手工销毁管理器创建的组件并期待管理器自动监控、重建它。

### 获取动态组件

外部系统不要长期缓存可能随 Feature 停用而销毁的裸指针。需要时查询并用弱引用：

```cpp
if (UMyPawnFeatureComponent* Feature =
    Pawn->FindComponentByClass<UMyPawnFeatureComponent>())
{
    // 使用前仍应检查其 Init State 或 Ready 条件。
}
```

更松耦合的方式是接口、Gameplay Message、Tag 或 Init State 委托，而不是宿主类直接包含 Feature 模块头文件。

### 跨模块 Tags 与 UObject 引用的两个易漏点

- [[#Native Gameplay Tags 定义]] Tags 在同一模块使用时最简单；若导出到多个模块，应在声明处使用定义它的模块导出宏，例如 `MYGAMECORE_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(...)`，并建立正确模块依赖。不要每个 GFP 都定义同名全局符号。
- 观察动态组件可用 `TWeakObjectPtr`；希望保活的配置/Widget 则需要被 Garbage Collection（GC，垃圾回收）正确追踪的引用，例如 UObject 成员的 `UPROPERTY`。普通非反射结构里的 `TObjectPtr` 不能仅凭名字就保证被 GC 扫描。
- 弱引用不延长生命周期，也不等于业务 Ready；每次回调仍检查对象和本轮上下文。引用被 GC 跟踪，也不等于 Feature 停用后可以继续调用已经 EndPlay 的组件。

### 停用的边界：撤销资源，不回滚整个世界

| 类型 | 停用时应做什么 |
|---|---|
| 注册请求、委托、输入绑定 | 移除本功能持有的项 |
| 临时 Widget、特效、定时器 | 结束或销毁本功能创建的对象/任务 |
| 持续 Ability/Effect | 根据设计取消或等待结束，按授予 Handle 回收 |
| 已经造成的伤害、位移、计分 | 按游戏规则保留；不能一般化为自动回滚 |
| 存档、下载等异步任务 | 明确取消、继续后台执行或等待完成，屏蔽旧回调 |

这也是为什么“停用必须可撤销”应该解释成**资源与持续行为有退出路径**，而不是承诺所有历史 gameplay 结果都能恢复。

---

## 组件已经存在，为什么还不能用

我们给冲刺增加一个依赖：速度、冷却和最大充能次数来自配置资产。组件的 BeginPlay 已经执行，但配置仍在加载。此时组件存在，不代表参数可用。

需要问的不是“再等几秒”，而是：**什么条件表示配置已到齐？谁保存结果？谁通知组件再次检查？**

### 先追踪配置数据，再讨论状态名

```mermaid
flowchart TD
    A["配置加载回调"] --> B{"结果成功且本轮请求仍有效？"}
    B -->|否| C["记录失败或忽略过期结果"]
    B -->|是| D["保存配置到本功能使用的数据位置"]
    D --> E["CheckDefaultInitialization"]
    E --> F{"下一阶段条件满足？"}
    F -->|否| G["本次返回，等待其他条件变化"]
    F -->|是| H["执行本阶段初始化并报告状态"]
```

图中“等待”不是阻塞线程。**数据已经保存，并不自动意味着状态已推进**；真正改变条件的入口还要触发检查。

本案例可把“配置已可读取”称为 DataAvailable，把“已使用配置建立运行数据”称为 DataInitialized。阶段名称本身不会替你加载配置或绑定输入。先理解条件与通知，再看状态注册、组件接入和实验代码；涉及其他 Feature 的完整结构模板放在 [[#带跨 Feature 依赖的 Init State 组件结构模板]]，不要把其中的 PawnExtension 当成空白工程已有对象。

### 为什么需要 Init State

多人游戏中的典型不确定顺序：

- Pawn 已 Spawn，但 Controller 尚未 Possess。
- Pawn 的 `PlayerState` 在客户端尚未复制到。
- PawnData/Experience 已选择，但软资源仍在异步加载。
- Ability System Component（ASC，能力系统组件）位于 PlayerState，Avatar Actor 是 Pawn，两者尚未完成关联。
- Enhanced Input Component 只存在于本地玩家且尚未创建。
- Game Feature 后激活，组件在 Actor BeginPlay 后才动态加入。

使用“Delay 0.2 秒”无法证明依赖已满足，而且会随网络、机器与帧率变化产生随机 Bug。Init State 将“时间猜测”替换为“条件检查 + 状态通知”。

### 数据模型

```text
一个 Actor
├─ Feature: PawnExtension  -> InitState.DataInitialized
├─ Feature: HeroInput      -> InitState.DataAvailable
├─ Feature: Health         -> InitState.GameplayReady
└─ Feature: Inventory      -> InitState.Spawned
```

- **FeatureName**：`FName`，在同一 Actor 内唯一标识一个功能实现者。
- **Implementer**：通常是 Component，也可以是其他 UObject。
- **Init State**：`FGameplayTag`。
- **全局顺序**：由每个 GameInstance 的 Component Manager 注册，所有 Actor 共用同一条线性顺序。

### 状态、条件、触发器：三个概念分别是什么

以一个需要 PlayerState 和配置资产的角色功能为例，下面是**项目设计示例**，不是所有组件必须照抄的条件：

| 跃迁 | CanChange 检查 | 谁再次触发检查 | HandleChange 的工作 |
|---|---|---|---|
| 无状态 → Spawned | Owner 和必要生命周期有效 | BeginPlay | 记录基础阶段 |
| Spawned → DataAvailable | 本角色所需 PlayerState、配置都可用 | OnRep、配置加载完成 | 通常只报告数据到齐 |
| DataAvailable → DataInitialized | 依赖组件达到约定阶段 | 依赖 Feature 通知 | 应用配置、建立本功能绑定 |
| DataInitialized → GameplayReady | 最终条件满足 | 同一次继续推进或后续回调 | 允许正常玩法访问 |

```mermaid
flowchart TD
    A["BeginPlay / OnRep / 加载完成 / 依赖通知"] --> B["CheckDefaultInitialization"]
    B --> C["ContinueInitStateChain"]
    C --> D{"下一阶段条件满足？"}
    D -->|否| E["本次返回；等待下一次触发"]
    D -->|是| F["执行该跃迁副作用"]
    F --> G["记录状态并通知订阅者"]
    G --> H{"还有下一阶段？"}
    H -->|是| D
    H -->|否| I["本次推进结束"]
```

**图解重点：**一次调用可以连续跨越多个阶段，也可以只前进一步甚至不动。它不是按帧自动执行的状态机。若配置已经加载完成，却没有任何入口再次调用检查，状态会继续停在原地。

例如：BeginPlay 时缺 PlayerState，停在 Spawned；OnRep_PlayerState 到来但配置还没到，仍停在 Spawned；加载完成后检查，推进到 DataAvailable；依赖组件就绪后再推进到 GameplayReady。这些回调到达顺序可以不同，判定结果应该一致。

### Lyra 四阶段语义

| 状态 | 推荐含义 |
|---|---|
| `InitState.Spawned` | 对象已 Spawn，组件完成基础注册，开始进入游戏生命周期 |
| `InitState.DataAvailable` | 本功能所需的复制引用、配置和异步数据已经可读取 |
| `InitState.DataInitialized` | 已使用数据完成一次性配置，例如初始化 ASC、授予能力、创建输入绑定 |
| `InitState.GameplayReady` | 初始化全部完成，正常玩法可以安全交互 |

Epic 说明：Lyra 5.0 早于这套 Init State，5.1 及之后的 Lyra 才是应参考的实现。详见 [Game Framework Component Manager — Lyra Example](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-framework-component-manager-in-unreal-engine)。

### 注册全局状态顺序

可在自定义 `UGameInstance::Init` 或等价的项目启动位置中注册。以下采用 Lyra 的四阶段语义：

```cpp
void UMyGameInstance::Init()
{
    Super::Init();

    if (UGameFrameworkComponentManager* Manager =
        GetSubsystem<UGameFrameworkComponentManager>())
    {
        Manager->RegisterInitState(TAG_InitState_Spawned, false, FGameplayTag());
        Manager->RegisterInitState(TAG_InitState_DataAvailable, false, TAG_InitState_Spawned);
        Manager->RegisterInitState(TAG_InitState_DataInitialized, false, TAG_InitState_DataAvailable);
        Manager->RegisterInitState(TAG_InitState_GameplayReady, false, TAG_InitState_DataInitialized);
    }
}
```

`RegisterInitState(NewState, bAddBefore, ExistingState)` 允许相对已有状态插入。顺序必须稳定，不能由加载顺序不确定的多个插件随意互相插入，否则“Reached or Later”的比较语义会变得不可预测。

### Native Gameplay Tags 定义

```cpp
// MyInitStateTags.h
#pragma once
#include "NativeGameplayTags.h"

UE_DECLARE_GAMEPLAY_TAG_EXTERN(TAG_InitState_Spawned);
UE_DECLARE_GAMEPLAY_TAG_EXTERN(TAG_InitState_DataAvailable);
UE_DECLARE_GAMEPLAY_TAG_EXTERN(TAG_InitState_DataInitialized);
UE_DECLARE_GAMEPLAY_TAG_EXTERN(TAG_InitState_GameplayReady);
```

```cpp
// MyInitStateTags.cpp
#include "MyInitStateTags.h"

UE_DEFINE_GAMEPLAY_TAG(TAG_InitState_Spawned, "InitState.Spawned");
UE_DEFINE_GAMEPLAY_TAG(TAG_InitState_DataAvailable, "InitState.DataAvailable");
UE_DEFINE_GAMEPLAY_TAG(TAG_InitState_DataInitialized, "InitState.DataInitialized");
UE_DEFINE_GAMEPLAY_TAG(TAG_InitState_GameplayReady, "InitState.GameplayReady");
```

### 组件接入约定

实现 `IGameFrameworkInitStateInterface` 的组件通常遵循：

1. `OnRegister`：`RegisterInitStateFeature()`。
2. `BeginPlay`：监听依赖 Feature 的变化，然后 `CheckDefaultInitialization()`。
3. 每个关键 `OnRep_*`、Possess/UnPossess、PlayerState 变化、异步加载回调：再次 `CheckDefaultInitialization()`。
4. `CanChangeInitState`：只检查进入目标阶段的前置条件，不做副作用。
5. `HandleChangeInitState`：执行该跃迁的一次性副作用。
6. `EndPlay`：`UnregisterInitStateFeature()`。

### 把条件函数补成可验证实验，而不是永远返回 true

先做一个**无 PawnExtension 依赖**的配置门闩实验，再引入跨组件依赖。对[[#带跨 Feature 依赖的 Init State 组件结构模板]]模板做以下明确替换：

1. 删除 BeginPlay 中针对 PawnExtension 的绑定；保留最后的 `CheckDefaultInitialization()`。
2. DataAvailable → DataInitialized 的分支暂时返回 `true`，因为这个实验没有其他 Feature 前置条件。
3. 在类中增加以下成员，补齐条件函数。
4. 保留[[#注册全局状态顺序]]的 GameInstance 注册和[[#Native Gameplay Tags 定义]] Tag 定义，并在 Project Settings 指定该 GameInstance 类。

```cpp
// 添加到组件 public 区域
UFUNCTION(BlueprintCallable, Category="InitStateTest")
void SupplyConfigForTest(int32 InMaxCharges);

// 添加到组件 private 区域
bool bConfigAvailable = false;
int32 MaxCharges = 0;
```

```cpp
bool UMyPawnFeatureComponent::IsRequiredDataAvailable() const
{
    return IsValid(GetOwner()) && bConfigAvailable && MaxCharges > 0;
}

void UMyPawnFeatureComponent::SupplyConfigForTest(int32 InMaxCharges)
{
    if (!HasBegunPlay() || bRuntimeBindingsCreated || InMaxCharges <= 0)
    {
        return;
    }
    MaxCharges = InMaxCharges;
    bConfigAvailable = true;
    CheckDefaultInitialization(); // 改变数据的入口负责重新检查。
}
```

初次 BeginPlay 不供应配置，状态应停在 Spawned；在测试蓝图按钮中调用 `SupplyConfigForTest(3)`，应一次推进到 GameplayReady。再调用一次不应重复初始化。故意删去最后一行检查，则数据虽然到齐，状态仍停住；恢复后验证问题消失。

这不是“用布尔变量伪装真正异步加载”的生产方案，而是用于单独验证**条件变化与推进通知的关系**。替换为真实数据源时，保留同样约束：加载成功先保存有效数据，再触发检查；加载失败记录错误并进入项目失败流程，不把 Ready 当作跳过错误的出口。

### 接真实 OnRep 与异步配置时的责任表

| 数据 | 所属对象 | 触发检查的位置 | 注意事项 |
|---|---|---|---|
| 角色的 PlayerState 引用 | Pawn | Pawn 的 OnRep_PlayerState 转发通知 | 组件不能靠声明同名函数接收 Pawn 的 OnRep |
| 功能自己的复制配置 | Feature Component | 自己的 ReplicatedUsing 回调 | 同时配置属性复制与 LifetimeProps |
| 服务器直接赋值的配置 | 服务器业务入口 | Setter 中主动检查 | 不依赖客户端 OnRep 自动在服务器执行 |
| 软资产加载结果 | 加载请求持有者 | 成功回调，核对激活代次后 | 失败不设置 DataAvailable |
| Controller/Input 更换 | Pawn/Controller 的适当入口 | 转发给功能组件的重新绑定接口 | 已初始化组件还需要解绑旧对象 |

模板中的 `OnRep_ConfigData`、`HandleControllerChanged` 等名称不会自动连到引擎事件。必须由真正拥有数据/事件的对象绑定或转发。跨模块转发使用核心接口/委托，避免宿主包含可选 Feature 的具体头文件。

### 协调其他 Feature

中心协调组件常采用：

```cpp
CheckDefaultInitializationForImplementers();

const bool bOthersReady = Manager->HaveAllFeaturesReachedInitState(
    GetOwningActor(),
    TAG_InitState_DataAvailable,
    GetFeatureName());
```

这样 PawnExtension 可以先推动同 Actor 上的 Hero/Input/Health 等 Feature，再等待它们全部达到 `DataAvailable`，最后统一进入 `DataInitialized`。

### 为什么分 DataAvailable 和 DataInitialized：用阶段打破循环

错误设计：A 必须等 B 初始化完成，B 又必须等 A 初始化完成，双方永久等待。正确拆分的一个例子：

```mermaid
flowchart LR
    H["Hero：自身数据可用"] --> P["PawnExtension：聚合数据条件"]
    P --> A["PawnExtension：完成共享初始化"]
    A --> B["Hero：建立依赖共享结果的输入"]
    B --> C["各自报告 GameplayReady"]
```

图中箭头表示**后者需要前者的结果**。Hero 可以先到 DataAvailable，不需要 PawnExtension 已经 DataInitialized；PawnExtension 收齐数据条件后初始化，Hero 才使用结果建立绑定。

审查任何依赖时都问三件事：等待的是哪一个 Feature、哪一个阶段、哪一个网络角色？不要只写“等其他组件 Ready”。`HaveAllFeaturesReachedInitState` 面向当前已登记的 Feature，**不能替你预测未来还会激活什么组件**；晚加入的可选功能应有自己的初始化与可用性，不应假定它会自动使整个 Actor 的既有 Ready 回退。

### 监听状态，避免丢事件

`RegisterAndCallForActorInitState` 和 `RegisterAndCallForClassInitState` 的 `bCallImmediately=true` 很重要：如果订阅时目标已经达到要求状态，会立即回调。它提供了 Extension Event 不具备的“晚订阅安全”。

### 蓝图里如何等待 Ready，并避免重复绑定

下图中的 UI 指 User Interface（用户界面），VFX 指 Visual Effects（视觉特效）。

```mermaid
flowchart TD
    A["UI / 表现对象开始工作"] --> B["获取目标 Actor 与它的 ComponentManager"]
    B --> C["注册 Actor Init State 委托；Call Immediately=true"]
    C --> D["回调：确认 Actor、FeatureName、状态"]
    D --> E{"该对象本轮已经建立表现？"}
    E -->|否| F["创建 Widget / VFX，保存返回对象"]
    E -->|是| G["跳过重复创建"]
    F --> H["结束时解除同一个委托，并移除自己创建的表现"]
```

参数不要留给猜测：Actor 填真正承载功能的 Pawn；FeatureName 填组件 `GetFeatureName` 返回的名字；RequiredState 选注册过的 GameplayReady Tag；Delegate 使用签名匹配的自定义事件。回调后检查目标仍有效，不使用一次查询成功就永久缓存的裸引用。

注册时可能同步回调，因此在注册之前先初始化自己的记录。结束时用对应的 Unregister Actor Init State Delegate 节点解除**同一个事件绑定**，不要临时创建一个长得一样的新事件作为替代。节点显示名/重载以当前版本为准。

纯蓝图最小实验在[[#实验 A：先用蓝图验证注入，不急着做冲刺]]已给出；它通过 BeginPlay 接入 Receiver，所以不能反过来用于证明“组件在 Actor 的 PreInitializeComponents 之前已存在”。需要早期生命周期保障时改用 C++ 基类。

### Ready 之后依赖失效怎么办

Controller 更换、ASC Avatar 更换或 LocalPlayer 变化时，之前的绑定可能失效。单纯再调用 `CheckDefaultInitialization()`，不一定会重新执行已经走过的跃迁。

把两类生命周期拆开：

- **一次性初始化**：配置解析、基础数据建立，用 Init State 表达。
- **可重复绑定关系**：Controller/Input/Avatar 变化，使用 `UnbindOldTarget → BindNewTarget`，并记录当前绑定目标。

如果业务确实需要重新初始化，要明确选择“销毁重建组件”或“显式注销/重建状态与资源”。不要只把当前 Tag 写回 Spawned，就以为先前的委托、能力、异步任务已经清理。对外开放功能时还应检查当前目标有效，而不是只看历史上是否到过 Ready。

### 它不是通用状态机

推荐把 Init State 设计为“从未初始化单调前进到可用”。**Component Manager 本身不强制状态转换限制**；转换检查由接口实现/项目代码负责。不要把推荐的初始化链误解为底层只能前进。它不适合承担：

- Ready → Dead → Ready；
- Menu → Match → Results；
- Weapon.Holstered ↔ Weapon.Equipped；
- 任意分支、并行或回退流程。

这些状态应使用专门状态机或 Gameplay Tags。Init State 只负责对象/功能初始化。

依据：[Epic 对 Reporting and Querying States 的说明](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-framework-component-manager-in-unreal-engine)。

---

## 不添加组件，也能扩展角色吗

现在组件能工作了，但输入对象可能晚到，也可能在换 Pawn 时变化。并非所有接入都需要“再添加一个组件”：有些功能只是给已有对象建立输入、UI 或能力绑定。

这一节从 Extension Handler 的注册与事件开始，重点跟踪：谁发送事件、Handler 何时存在、晚到时如何检查现状、在哪里保存绑定记录，以及退出时只撤销哪些内容。

先理解接入协议，再考虑自定义 Action。可运行结构的观察日志实验见 [[#先实现一个可审查的 Action：按上下文观察 Character]]；它用于验证接入和清理，不假装已经实现正式输入系统。

### Extension Handler

`AddExtensionHandler` 不一定创建组件，而是监听某个 Actor Class 的 Receiver/扩展事件：

```cpp
TSharedPtr<FComponentRequestHandle> ExtensionHandlerHandle;

ExtensionHandlerHandle = Manager->AddExtensionHandler(
    AMyExtensibleCharacter::StaticClass(),
    UGameFrameworkComponentManager::FExtensionHandlerDelegate::CreateUObject(
        this, &ThisClass::HandleCharacterExtension));

void UMyExtensionOwner::HandleCharacterExtension(AActor* Actor, FName EventName)
{
    if (EventName == UGameFrameworkComponentManager::NAME_ExtensionAdded ||
        EventName == UGameFrameworkComponentManager::NAME_ReceiverAdded)
    {
        // 建立绑定；代码应幂等。
    }
    else if (EventName == UGameFrameworkComponentManager::NAME_ExtensionRemoved ||
             EventName == UGameFrameworkComponentManager::NAME_ReceiverRemoved)
    {
        // 解除绑定、撤销输入、清除 UI 等。
    }
}
```

内置常量包括：

- `NAME_ReceiverAdded`
- `NAME_ReceiverRemoved`
- `NAME_ExtensionAdded`
- `NAME_ExtensionRemoved`
- `NAME_GameActorReady`

也可以使用项目自定义 `FName` 事件，例如 Lyra 的 `NAME_BindInputsNow`。

### 发送瞬时扩展事件

```cpp
static const FName NAME_BindFeatureInput(TEXT("BindFeatureInputNow"));

UGameFrameworkComponentManager::SendGameFrameworkComponentExtensionEvent(
    GetOwner(), NAME_BindFeatureInput);
```

关键语义：

- 事件不缓存；发送时没有 Handler，之后注册的 Handler 不会补收。
- Handler 必须同时处理“已存在 Actor 在 Handler 注册后收到 `ExtensionAdded`”以及自定义事件。
- 每个绑定操作都应可重复执行且不产生重复 Delegate/Input Mapping。
- 在 `ExtensionRemoved` / `ReceiverRemoved` 和 Feature Deactivation 中做对称撤销。

如果消费者必须晚到也能判断“已经 Ready”，改用 Init State、Gameplay Tag 或持久属性。

### 事件矩阵：谁发生变化，谁负责通知

| 发生的事情 | Handler 常见收到的事件 | 业务响应 |
|---|---|---|
| Handler 已存在，Actor 加入 Receiver | ReceiverAdded | 尝试接入该 Actor |
| Actor 已存在，后来注册 Handler | ExtensionAdded | 检查 Actor 当前条件，尝试补接入 |
| Actor 注销 Receiver | ReceiverRemoved | 撤销该 Actor 对应的副作用 |
| 释放 Handler 注册 | ExtensionRemoved | 撤销该 Handler 管理的副作用 |
| 项目报告输入就绪 | 自定义 BindInputsNow | 再次尝试建立输入绑定 |
| 项目报告 Actor 可扩展 | GameActorReady | 由项目约定其含义和发送时机 |

`GameActorReady` 是事件名称，不是“引擎会替任何 Actor 自动检测并广播就绪”的承诺。不同版本的注册扫描细节应看源码，但业务操作都应幂等，不能依赖“回调只发生一次”。

```mermaid
sequenceDiagram
    participant P as Pawn / 输入提供者
    participant M as ComponentManager
    participant H as 后激活的 Handler
    P->>M: BindInputsNow，但目前没有 Handler
    Note over M: 不保存这次历史事件
    H->>M: 注册 Handler
    M-->>H: ExtensionAdded，提供既有 Actor
    H->>P: 查询当前 Input 是否可用
    P-->>H: 已经可用
    H->>H: EnsureBound，只创建一次绑定
```

**图解重点：**晚到安全不是“重播所有事件”，而是“注册时检查当前条件 + 以后继续监听变化”。处理入口可以统一为 `EnsureBound(Actor)`，撤销入口统一为 `RemoveBindings(Actor)`；用 Actor 到 BindingHandles 的表记录自己做过什么，不用一个全局 `bBound` 代表所有 Pawn。

### 三种解耦通道

| 通道 | 特性 | 典型用途 |
|---|---|---|
| Component Request | 有状态、引用计数、作用于既有与未来 Receiver | 给 Pawn/Controller/GameState 添加功能组件 |
| Extension Event | 无状态、瞬时、只有当时已注册的 Handler 能收到 | “现在绑定输入”“Actor 已准备好”等握手事件 |
| Init State | 有状态、全局线性排序、可晚订阅立即回调 | 等待复制数据和跨组件依赖到齐 |

### 何时需要自定义 Action

- 注册项目专属输入映射或 UI Layout；
- 给符合条件的 Actor 授予 Ability Set；
- 注册 Gameplay Cue、Message Handler、Data Layer；
- 在 LocalPlayer/GameInstance/World 上创建非 Actor Component 对象；
- 应用项目自定义资源 Bundle 或配置。

若只是给 Actor 添加组件，优先用内置 `UGameFeatureAction_AddComponents`，不要重复造轮子。

### 扩展为输入 Action 时，给副作用建立“账本”

日志观察只是接入骨架。正式输入 Action 还应为每个目标记录 InputComponent 弱引用、Input Binding Handles、LocalPlayer/输入子系统、自己取得的 Mapping Context 使用权，以及当前激活代次。

```mermaid
flowchart TD
    A["ReceiverAdded / ExtensionAdded / BindInputsNow"] --> B["检查当前本地玩家与输入对象"]
    B --> C{"已绑定同一目标和本轮代次？"}
    C -->|是| D["不重复绑定"]
    C -->|否| E["释放旧记录，再建立新记录"]
    E --> F["保存自己获得的每个 Handle"]
    G["ReceiverRemoved / 停用 / 目标更换"] --> H["先禁止新操作"]
    H --> I["移除自己的 Input Bindings"]
    I --> J["释放 Mapping 使用权及其他资源"]
    J --> K["清空记录；再次清理仍安全"]
```

如果两个 Feature 共用同一个 Mapping Context，不能一个停用就盲目 `RemoveMappingContext`。要么使用彼此独立的 Mapping，要么由项目服务管理共享使用权。类似地，不要用“清空玩家所有输入/清除全部能力”冒充对称撤销。

### 正确实现的十项要求

1. `Activating` 可重复调用，不产生重复注册。
2. `Deactivating` 完全对称撤销。
3. 按 `FGameFeatureStateChangeContext` 隔离 PIE/World。
4. 处理 Feature 先激活、GameInstance 后创建的情况。
5. 处理 Active 期间 World 切换。
6. 所有 Delegate 保存 Handle 并解除。
7. 所有 `FComponentRequestHandle` 持久保存。
8. 异步回调使用弱对象指针，并在完成时确认 Action/Context 仍有效。
9. 若停用要等异步任务，正确使用 `PauseDeactivationUntilComplete`。
10. 实现 `IsDataValid` 检查空类、错误路径、客户端/服务器均未选择、非法依赖等配置问题。

### Register 与 Activate 的选择

- 用户在主菜单中也要看到并修改 Feature 的可重映射按键：可在 Register 阶段登记“配置定义”。
- 只有进入该玩法才应真正加入 LocalPlayer Mapping Context：在 Activate 阶段应用。
- 数据表需被 Asset Manager 发现不等于玩法已生效；注册与激活职责应分开。

---

## 功能本身如何加载和停用

前面把 Feature 的激活视为实验按钮。现在追踪这个按钮背后的流程：从插件名称解析 URL，提出异步目标请求，处理完成结果，再决定业务是否可以继续。

要分别记录“插件当前处于什么状态”和“当前请求者是否仍需要它”。玩家退出后，旧加载回调仍可能返回；对象还活着不代表这一轮任务仍有效。下面把状态层级、Action 回调、请求所有权和异步清理放在同一条流程中。

### 目标状态

公开的 `EGameFeatureTargetState` 有四个主要目标：

```text
Installed → Registered → Loaded → Active
```

| 目标状态 | 概念说明 |
|---|---|
| `Installed` | 插件数据已在磁盘/安装介质可用 |
| `Registered` | 插件与 `GameFeatureData` 已登记，相关 Primary Assets 可进入发现体系 |
| `Loaded` | 代码/资源已加载到可激活状态，但玩法 Action 尚未应用 |
| `Active` | Actions 已应用到相应上下文，功能正在生效 |

内部状态机还有检查、下载、安装、挂载、卸载、错误等过渡状态；业务代码应面向公开目标和异步完成结果，不要依赖内部过渡枚举。公开目标枚举见 [EGameFeatureTargetState](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/EGameFeatureTargetState)。

### 四个目标状态不是四个同步函数调用

```mermaid
stateDiagram-v2
    Installed --> Registered: 发现并登记
    Registered --> Loaded: 加载激活所需内容
    Loaded --> Active: 应用 Actions
    Active --> Loaded: 撤销 Actions
    Loaded --> Registered: 释放加载阶段内容
    Registered --> Installed: 撤销登记
```

这是**目标层级的教学简图**，省略内部过渡、错误和下载状态，不是所有版本公开函数的一对一映射。调用加载接口是“提出目标请求”，返回后不代表目标已经达到；应在完成回调处理结果。`Loaded` 也不等于插件目录里的全部资产都驻留内存，实际加载集还与 Bundle、软引用及项目策略有关。

| 业务意图 | 需要记录 | 完成后验证 |
|---|---|---|
| 进入玩法 | 请求者、目标 Feature、请求代次 | 成功且请求仍有效，再开放业务 |
| 退出玩法 | 该请求者持有的 Feature 所有权 | 没有其他请求者需要时才降级 |
| 加载失败 | 错误结果、影响的玩法、重试策略 | 不把失败当成 Ready，不无限重试 |
| 加载期间退出 | 已取消的请求代次 | 迟到成功不能恢复已退出的玩法 |

### `UGameFeatureAction` 生命周期

| 回调 | 适合做什么 |
|---|---|
| `OnGameFeatureRegistering` | 注册数据类型、全局定义；即使从未 Active 也可能调用 |
| `OnGameFeatureLoading` | 为近期激活准备/加载 |
| `OnGameFeatureActivating(Context)` | 对匹配上下文创建请求、注册 Handler、应用功能 |
| `OnGameFeatureActivated` | Feature 已完全 Active 后通知 |
| `OnGameFeatureDeactivating(Context)` | 撤销功能；必要时暂停异步 Deactivation |
| `OnGameFeatureUnloading` | 释放加载阶段资源 |
| `OnGameFeatureUnregistering` | 撤销注册阶段内容，不会在重新注册前再次激活 |

官方 API 特别说明：`OnGameFeatureDeactivating` 后可能很快再次激活，因此“停用”和“永久销毁”不能混为一谈。参见 [UGameFeatureAction](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeatureAction)。

### 为调试入口解析 PluginURL

不要猜测磁盘路径或把 GFD 资产路径当 PluginURL。对于已被系统发现的内置插件，可先解析名称，再调用[[#动态激活 API]]的异步激活接口：

```cpp
FString PluginURL;
if (!UGameFeaturesSubsystem::Get().GetPluginURLByName(
        FStringView(TEXT("DashFeature")), PluginURL))
{
    UE_LOG(LogTemp, Error, TEXT("DashFeature 未被 Game Features 系统发现"));
    return;
}
// 将 PluginURL 传给 LoadAndActivateGameFeaturePlugin，等待完成回调。
```

这段属于项目调试函数体，不是独立模块。所在 `.cpp` 包含 `GameFeaturesSubsystem.h`，模块添加 `GameFeatures` 依赖；正式系统还需要[[#Runtime 激活的引用所有权]]的所有权管理。解析失败应先检查插件发现、目录和策略，而不是直接拼接一个 URL 绕过问题。参考：[GetPluginURLByName](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesSubsystem/GetPluginURLByName?application_version=5.8)。

### 动态激活 API

```cpp
#include "GameFeaturesSubsystem.h"

UGameFeaturesSubsystem::Get().LoadAndActivateGameFeaturePlugin(
    PluginURL,
    FGameFeaturePluginLoadComplete::CreateLambda(
        [](const UE::GameFeatures::FResult& Result)
        {
            if (Result.HasError())
            {
                // 记录 Result 的错误码/文本；不要假定成功。
            }
        }));
```

配对接口包括：

- `DeactivateGameFeaturePlugin`：目标回到 Loaded；
- `UnloadGameFeaturePlugin`：进一步释放加载数据；
- `ReleaseGameFeaturePlugin`：释放 Feature 数据但不从磁盘卸载；
- `ChangeGameFeatureTargetState`：显式指定目标状态；
- `GetPluginState`：查询状态。

API 见 [UGameFeaturesSubsystem](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesSubsystem) 和 [LoadAndActivateGameFeaturePlugin](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesSubsystem/LoadAndActivateGameFeaturePlugin)。

### 内置启动策略

默认 `UDefaultGameFeaturesProjectPolicies` 会按照插件描述中的自动注册、加载、激活设置处理内置 GFP；项目也可继承 `UGameFeaturesProjectPolicies` 并在 **Project Settings → Game Features** 指定，以实现平台、权限、版本、Downloadable Content（DLC，可下载内容）、服务器类型或体验选择策略。

不要让所有 Feature 默认 Active：

- 基础且任何模式都需要的功能可以开机 Active。
- 菜单需要发现但不执行的内容可 Registered/Loaded。
- 模式、地图、赛季内容由 Experience/会话流程按需 Active。

### Runtime 激活的引用所有权

多个 Experience/系统可能都要求同一 Feature。不要简单地在任何一个调用方结束时直接 Deactivate；应建立项目级引用所有权：

```text
Experience A ─┐
              ├─ Feature Request RefCount ──> DashFeature Active
Playlist B  ──┘
```

只有最后一个有效请求释放后才把目标状态降级。较新 API 中存在 Feature State Handle/Reference Controller 相关能力；具体用法随版本变化，应以本地 `GameFeatureStateHandle*.h` 为准。

### 插件还活着，不代表这一轮激活还活着

```mermaid
sequenceDiagram
    participant A as Action / 玩法请求者
    participant L as 异步加载
    A->>L: 第 1 轮启动加载，Generation=1
    A->>A: 停用第 1 轮，标记无效
    A->>L: 第 2 轮启动加载，Generation=2
    L-->>A: 第 1 轮回调迟到
    A->>A: 对象还在，但代次不匹配，丢弃业务结果
    L-->>A: 第 2 轮回调完成
    A->>A: 对象、Context、代次、目标均有效才应用
```

弱指针只回答“对象是否还存在”，不能回答“这个结果是否属于当前任务”。实践中为每轮激活分配新的 Context 运行记录或递增 Generation；停用后拒绝旧记录产生新副作用。能取消的任务主动取消，但仍要防范已经排队的回调。

暂停 Deactivation 只适合**必须等清理完成才能继续**的操作。应设计失败、超时和重复完成路径，让恢复委托至多执行一次；如果任务永不返回，加载界面也应能诊断，而不是无限等待。Action 自己发起的任意异步任务，不会仅因为在 `OnGameFeatureActivating` 中启动，就自动成为插件状态机的完成屏障。

### 停用可异步等待

如果需要等待异步存档、动画退出或资源释放：

```cpp
FSimpleDelegate Resume = Context.PauseDeactivationUntilComplete(TEXT("MyActionCleanup"));

// 异步任务完成后，必须在 Game Thread 调用：
Resume.ExecuteIfBound();
```

不要忘记执行 Resume，否则状态机会永久卡在 Deactivating。API 见 [FGameFeatureDeactivatingContext](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/FGameFeatureDeactivatingContext)。

---

## 换成多人游戏后哪里不同

先前实验只证明本地能注入组件。进入多人环境后，不能把“服务器激活了插件”直接理解为“客户端也完成了加载”，也不能把两个同类组件视为同一个网络对象。

继续沿冲刺功能追踪三条链：**本地输入如何产生意图，权威侧如何校验执行，状态与表现如何到达客户端**。同时区分插件可用、组件存在和业务数据就绪；后面的时序图是项目协调方案，不是引擎自动保证的网络包顺序。

### 三种就绪：插件、对象、业务数据

图中的 ID 指 Identifier（标识符），Experience ID 是项目约定的玩法体验标识，不是插件文件路径。

```mermaid
sequenceDiagram
    participant S as 服务器
    participant C as 客户端玩法协调器
    participant G as 客户端 GameFeatures
    participant P as 客户端 Pawn / 组件
    S-->>C: 权威 Experience ID + 配置版本
    C->>G: 解析白名单并请求加载激活
    G-->>C: 本地激活结果
    Note over C,G: 第一层：所需插件可用
    S-->>P: Actor 与动态组件复制（概念步骤）
    Note over P: 第二层：对象已存在
    S-->>P: 后续引用 / 配置数据到齐
    P->>P: OnRep 等入口推动 Init State
    Note over P: 第三层：本组件业务 Ready
    C->>C: 汇总项目所需条件，决定开放交互
```

该图表示一种**项目加载屏障设计**，不是 UE 自动保证的网络包顺序；Actor、属性、插件加载的实际到达可能交错。应在可能复制 Feature 类之前让客户端具备所需类/内容，或用经验证的复制与加载协调方案。不能假设类尚不可用时网络层会替任意 GFP 完成全部加载。

客户端“已加载”回执只用于协调，不是服务器信任其伤害、冷却或库存的依据。建议回执包含请求代次/Experience 版本，拒绝旧请求的迟到回执；缺少必需内容则超时退出或回到菜单，可选内容则按项目约定降级。

### Feature 激活本身不复制

`UGameFeaturesSubsystem` 在每个进程中运行。服务器调用 `LoadAndActivateGameFeaturePlugin` 不等于远端客户端自动调用同一函数。

推荐协议：

1. 服务器权威选择 Experience/Playlist/Feature Set。
2. 将稳定的 Experience ID 或 Feature Set ID 通过 GameState/会话数据复制给客户端。
3. 每个客户端解析为允许的插件列表并本地加载、激活。
4. 服务器等待必要客户端完成，或采用进入比赛前的加载屏障。
5. 不信任客户端声明；服务器仍对能力、伤害、库存、分数等权威校验。

不要直接复制本机绝对插件路径或任意 URL 给客户端执行；应复制白名单中的逻辑 ID。

### Actor 类型与 Client/Server 选项

| 目标 | 存在位置 | 典型 Feature 逻辑 |
|---|---|---|
| GameMode | 仅服务器 | 规则、Spawn、胜负条件 |
| GameState | 服务器 + 所有客户端 | 全局复制状态、阶段、计分 |
| PlayerController | 服务器 + 所属客户端 | 所有者输入、相机、Owner-only Remote Procedure Call（RPC，远程过程调用） |
| PlayerState | 服务器 + 所有客户端 | 玩家身份、分数、队伍、持久 ASC |
| Pawn/Character | 服务器 + Relevant 客户端 | 移动、Avatar、交互、表现 |
| Heads-Up Display（HUD，游戏内信息显示界面）/LocalPlayer 相关 | 仅本地客户端 | UI、输入、提示 |

配置 `FGameFeatureComponentEntry`：

- Server Component：权威规则/数据。
- Client Component：表现、输入或本地预测辅助。
- 两者都选：组件代码必须根据 `HasAuthority()`、`IsLocallyControlled()`、NetMode 进一步分支。

### 不同网络角色需要等待的东西不同

| 执行位置 | 通常需要的条件 | 不应该无条件等待 |
|---|---|---|
| Dedicated Server | 权威配置、规则对象、必要 PlayerState/ASC | LocalPlayer、UI、输入设备 |
| 所属客户端 Pawn | 本地控制关系、输入准备、收到的配置 | 服务器专属 GameMode |
| 其他玩家的模拟代理 | 表现所需复制状态 | 对方 PlayerController、本地输入组件 |
| Listen Server 的本地主机 | 同时处理权威与本地玩家职责 | 不能用两个互斥分支漏掉其中一边 |

Client/Server Entry 是创建策略，不等于 `HasAuthority()` 或 `IsLocallyControlled()` 的替代物。例如纯本地输入组件还要确认 Owner 真的是本地控制 Pawn；不要给所有远端角色都等待输入组件。

### 动态组件复制

要让组件状态复制，需要同时满足：

- Owner Actor 本身被复制且对目标连接 Relevant；
- 组件设置为复制（例如 `SetIsReplicatedByDefault(true)`）；
- 复制属性使用 `UPROPERTY(Replicated/ReplicatedUsing)` 并实现 `GetLifetimeReplicatedProps`；
- 动态创建和注册发生在正确一侧；
- Feature 的客户端/服务器激活策略不会导致重复的“本地组件 + 服务器复制组件”设计冲突。

最简单的规则：

- 纯服务器组件：仅 Server Entry。
- 纯本地 UI/Input：仅 Client Entry，内部再检查 Local Controller。
- 需要复制状态的 Gameplay 组件：以服务器权威实例为核心，明确验证动态 Subobject/Component 复制行为；不要只因为 Client Entry 也创建了同类组件就认为两边是同一网络对象。

### DashFeature 的联网拆分方案

下面是建议的**工程设计**，不是对[[#实验 B：将日志组件替换为最小 C++ 冲刺组件]]添加几个 Replicated 标记就能得到的完整网络移动方案：

```mermaid
flowchart LR
    I["所属客户端：本地输入组件"] -->|意图请求| A["服务器：冲刺规则 / 权威冷却"]
    A -->|合法后执行| M["经过验证的移动或 GAS 能力实现"]
    A -->|状态复制| V["相关客户端：冷却 / 表现"]
    A -->|拒绝| C["所属客户端：纠正预测或更新提示"]
```

建议拆成独立的本地输入职责与权威规则职责。服务器验证角色拥有权、当前状态、冷却和方向参数；移动预测/校正应接入项目选择的 CharacterMovement/GAS 方案，而不是把客户端 `LaunchCharacter` 的结果当权威。

动态复制组件由服务器创建后，其创建/销毁可随 Actor 复制；客户端也能创建本地非复制组件，但两者不能仅凭类名相同就视为同一网络对象。**Server Entry 不等于客户端绝不出现这个组件**，复制本身可能使它出现在客户端。Owner 与组件都要启用复制，属性还需对应复制声明。参见 [Epic：Actor Component Replication](https://dev.epicgames.com/documentation/en-us/unreal-engine/replicating-actor-components-in-unreal-engine)。

对于内置 Add Components，是否跳过非 Authority 上的复制组件创建，应查看目标版本 `CreateComponentOnInstance` 等实现；不要用自己手写的双端 NewObject 模拟它，再据此推断引擎行为。若组件还包含需要复制的普通 UObject 子对象，应另行核对所用复制系统的子对象注册流程；`SetIsReplicatedByDefault` 不会自动解决所有嵌套 UObject 的复制。

### 初始化状态与复制

Init State 本身是本地协调数据，不应被误认为网络状态复制。客户端根据自己实际收到的 `OnRep` 数据推进；服务器根据权威数据推进。两边达到 Ready 的时间可以不同，这是正常且必要的。

### Travel、重生和断线重连

必须测试：

- Seamless Travel 前后的 GameInstance 保留与 World 重建；
- PlayerState 复制与 Pawn 重生；
- Controller 重新 Possess；
- Feature 在 Travel 中持续 Active，但旧 World 的 Handle/组件已清理；
- Late Join 客户端先得到 Experience ID，再补激活所需 Feature；
- 断线重连不会重复授予能力、物品或输入。

### Late Join 与 Travel 的验收标准

Late Join 必须从**当前权威配置**恢复，而不是期待收到开局时一次性的 Multicast/Extension Event。Travel 测试则记录旧 World 的解绑、新 World 的接入，以及被保留 Actor 的重新关联。判定成功不能只看最终角色出现，还应检查：

- 输入绑定数量没有翻倍；
- 同一个玩家没有再次获得不应重复发放的永久物品/能力；
- 旧 Pawn 的异步回调不会作用到新 Pawn；
- 临时 Feature 在新地图是否仍应生效，由明确配置决定，而不是靠残留静态变量。

---

## 回到 Lyra，看真实工程如何组织

带着前面的疑问再看 Lyra，而不是重新背一份类清单：谁决定启用哪些 Feature？谁等待加载？谁给 Pawn 提供数据？谁在 PlayerState 或输入到达时继续初始化？

先从 Experience 选择入口一路读到 Pawn，再回头定位具体 Action。下面保留真实类型名称与阅读入口，同时区分 Lyra 示例代码和引擎插件能力。

### 源码阅读路线：先看一次启动，再追局部组件

建议按下面顺序阅读**与你的引擎版本匹配的 Lyra**；这是定位路线，不保证每个版本的具体私有函数名称一致：

| 顺序 | 搜索类型/符号 | 阅读时回答的问题 |
|---|---|---|
| 1 | LyraExperienceDefinition / LyraExperienceActionSet | Experience 声明了哪些资产、Actions、插件？ |
| 2 | LyraGameMode / Experience 选择入口 | 选择来自哪里？何时确定？ |
| 3 | LyraExperienceManagerComponent | 如何加载资源、激活 GFP、统计完成或失败？ |
| 4 | Experience 加载完成回调 / 玩家生成流程 | 什么时候允许 Pawn 生成与玩法开始？ |
| 5 | ModularCharacter / LyraCharacter | Receiver 在何处注册，Pawn 事件如何转发？ |
| 6 | LyraPawnExtensionComponent / LyraHeroComponent | 每次状态跃迁检查什么，谁唤醒下一次检查？ |
| 7 | GameFeatureAction_AddInputBinding 等项目 Action | 激活时如何补接既有 Pawn，停用时如何撤销？ |

```mermaid
flowchart TD
    E["选择 Experience"] --> L["加载 Experience 与所需资产"]
    L --> F["请求相关 GFP 激活并处理结果"]
    F --> A["应用 Experience / ActionSet 的 Actions"]
    A --> N["通知体验加载完成"]
    N --> P["玩家生成与 Pawn 配置流程"]
    P --> I["PawnExtension / Hero 本地初始化链"]
    I --> R["各组件 GameplayReady"]
```

**图解重点：**Experience 完成与 Pawn Ready 是不同层级的通知。不要把图简化成“Experience 加载完成，所以所有 Pawn 立即可用”。晚加入玩家、新 Pawn、后加载的可选功能仍有各自的初始化。

`UGameFeatureAction_WorldActionBase` 等名称可能来自 Lyra 项目实现，不能仅凭名字就假定空白引擎工程能直接继承。迁移前逐个确认其源码位置、依赖模块与用途。

### Experience 是“高级 GameMode 配方”

Lyra 的 `LyraExperienceDefinition` 不只是 GameMode Class，而是把一次玩法体验所需的内容集中描述：

- 需要激活的 Game Feature Plugins；
- 默认 PawnData；
- Experience 自身 Actions；
- 可复用 Action Sets；
- 输入、能力、UI、地图/模式相关配置。

选择 Experience 后再加载需要的 Feature，例如 ShooterCore 提供射击基础机制，ShooterMaps 提供地图。官方概览见 [Lyra Sample Game](https://dev.epicgames.com/documentation/en-us/unreal-engine/lyra-sample-game-in-unreal-engine)。

### Lyra Pawn 初始化中心

两个关键组件：

- `ULyraPawnExtensionComponent`：PawnData、Controller、PlayerState/ASC、总体初始化协调。
- `ULyraHeroComponent`：本地玩家输入、相机等玩家控制功能。

典型顺序：

```mermaid
sequenceDiagram
    participant Pawn
    participant Ext as PawnExtension
    participant Hero as HeroComponent
    participant PS as PlayerState/ASC
    participant Mgr as ComponentManager

    Pawn->>Mgr: Register Receiver
    Ext->>Mgr: RegisterInitStateFeature
    Hero->>Mgr: RegisterInitStateFeature
    Ext->>Mgr: Spawned
    Hero->>Mgr: Spawned
    PS-->>Ext: PlayerState/PawnData 到齐
    Ext->>Hero: 推动其他 Implementers 检查
    Hero->>Mgr: DataAvailable
    Ext->>Mgr: 等全部 Feature DataAvailable
    Ext->>Mgr: DataInitialized
    Mgr-->>Hero: 依赖状态变化通知
    Hero->>Mgr: DataInitialized
    Ext->>Mgr: GameplayReady
    Hero->>Mgr: GameplayReady
```

### Feature-specific Input

Lyra 的 Feature Action 监听 Pawn 扩展事件，在 HeroComponent 确认本地 Input Component 已可用时发送类似 `BindInputsNow` 的事件。这样：

- Feature 可以后激活；
- Pawn 可以后 Spawn；
- 输入组件可以后到；
- 每个 Feature 管理自己的 Input Mapping/Ability Input；
- 停用时可以撤销自己添加的映射。

这比把所有输入写进一个角色蓝图更适合模式插件化。

### GAS 的归属模式

Lyra 将 ASC 放在 PlayerState，使能力/属性可跨 Pawn 存续；PawnExtension/HeroComponent 在 Possess、UnPossess、死亡/重生时负责 Avatar 初始化和 Pawn 相关 Ability Set 的授予/回收。相关官方说明见 [Abilities in Lyra](https://dev.epicgames.com/documentation/en-us/unreal-engine/abilities-in-lyra-in-unreal-engine)。

可借鉴原则：

- 谁授予 Ability Set，谁保存 Granted Handles 并负责移除。
- Feature 停用、Pawn 销毁、UnPossess 三条路径都要可安全重复清理。
- 授予能力前等待 ASC Owner/Avatar 与 PawnData 确定，不用 Delay。

### 不应照搬的部分

- Lyra 是示例与学习资源，不是所有项目的基础框架。
- Experience、Action Set、UI Extension、Gameplay Message 等很多类型属于 Lyra 项目代码，并非 `ModularGameplay` 引擎插件直接提供。
- 只移植自己理解并会长期维护的层；否则升级 UE 时会形成大量示例代码分叉。

### 借鉴而不是整套搬运

如果只需要冲刺，不必先复制整个 Experience 系统。可以先由 GameInstance 中的项目服务管理一个 Feature ID，验证加载与停用；当多个模式需要组合 PawnData、UI、输入和功能集合时，再引入数据驱动的 Experience 配方。

迁移每个 Lyra 类型时写一行“为什么需要它”：若只是因为另一个复制来的类型引用它，就应重新审视边界。尤其不要把 Lyra 的输入配置、Ability Set 授予和 UI Extension 当成 GameFeatures 插件默认附赠的行为。

---

## 从编辑器走到打包运行

在编辑器中能激活，只证明当前开发环境里的内容可用。资产有没有进入目标平台的包、容器是否已安装挂载、可选功能缺失时核心能否启动，是另外几层问题。

用一个 DashConfig 资产追踪构建到运行的路径，再检查依赖方向和项目分层。不要用“换成软引用”概括 Cook、交付和原生代码依赖的全部问题。

### 不要把六个资源阶段混成“加载插件”

```mermaid
flowchart TD
    A["编辑器：资产与插件依赖"] --> B["Cook：转换目标平台所需资产"]
    B --> C["分包：决定内容所在容器 / Chunk"]
    C --> D["交付安装：文件到达玩家设备"]
    D --> E["挂载与发现：路径可解析、资产可查询"]
    E --> F["运行时加载：对象进入内存"]
    F --> G["激活：Action 应用玩法副作用"]
```

这是构建到运行的概念流程，实际工具可能把部分工作合并。每一层失败的症状不同：Cook 漏资源，重试激活无用；文件没安装，软路径正确也无用；资产加载成功，未 Activate 仍可能没有组件；Deactivate 成功，也不等于所有资产立刻从内存释放。

### 依赖方向

推荐：

```text
Engine / Stable Shared Contracts
            ↑
        Core Game
            ↑
     Game Feature Plugins
```

宿主 Core 不应硬引用某个可选 Feature 的类或资产，否则会：

- 破坏可选性；
- 形成循环依赖；
- 提前加载 Feature；
- 将 Feature 内容意外打入基础 Chunk；
- 使停用/卸载失去意义。

跨边界通信优先：

- 引擎/核心模块定义的接口；
- Gameplay Tags；
- Gameplay Message/事件总线；
- Data Registry；
- Soft Object/Class Reference；
- Component Manager Extension Event / Init State。

### 用依赖方向判断“模块化”是否真实

```mermaid
flowchart BT
    F1["DashFeature：冲刺实现"] --> C["共享契约：接口 / Tag / 数据约定"]
    F2["RaceMode：玩法组合"] --> C
    H["宿主角色 / 模式选择"] --> C
    F1 -.->|"配置指向可扩展宿主类"| H
```

图中实线表示对共享契约的依赖，虚线表示 Feature 配置可以选择宿主目标。**不应出现宿主为了可选冲刺而反向包含 DashFeature 的具体组件头文件**。主工程和插件的模块放置还需符合 Unreal Build Tool（UBT，虚幻构建工具）的模块层级；希望 Feature 可复用时，稳定 Actor 基类和接口可以下沉到共享 Runtime 插件，而不是强迫所有插件依赖游戏可执行模块。

两个典型反例：

- Core 中写 `FindComponentByClass<UDashFeatureComponent>()` 并包含该插件头文件：运行时查找虽动态，编译依赖仍然存在。应改查共享接口，或让 Feature 自行订阅角色事件。
- 公共契约接口参数直接使用某个 Feature 的私有配置类型：接口表面上放在 Core，实际上仍把可选实现泄漏给宿主。

目录分开不代表依赖已解耦。判断标准是：不启用可选功能时，核心是否还能构建、启动并解释“功能不可用”；功能变化是否要求核心频繁同步修改。

### `UGameFeatureData` 与 Asset Manager

`UGameFeatureData` 是 Primary Data Asset，可以声明插件层级中需要扫描的 Primary Asset Types。注册 Feature 时，Game Features 会把相应资产扫描信息接入 Asset Manager。Asset Manager 再负责：

- Primary Asset 发现；
- Soft Reference 异步加载；
- Asset Bundle；
- Cook 规则；
- Chunk 归属和审计。

基础概念见 [Asset Management](https://dev.epicgames.com/documentation/en-us/unreal-engine/asset-management-in-unreal-engine)。

### 用一个资产追踪完整路径

以 `/DashFeature/Data/DA_DashConfig` 为例，它软引用冲刺音效和 VFX：

| 阶段 | 应检查的内容 |
|---|---|
| 编辑器 | 配置类是否有正确 PrimaryAssetId；GFD 或项目扫描规则是否覆盖其类型与目录 |
| 依赖审计 | Core 是否通过某个蓝图默认值硬引用该配置，破坏可选性 |
| Cook | Cook 规则是否包含配置及所需的二级资产；不要只验证编辑器可加载 |
| Chunk | 实际审计结果中资产属于哪个 Chunk；共享资产是否被拉入基础包或多个容器 |
| 运行时 | 所在容器已安装挂载，配置和软引用加载结果均有效 |
| 停用后 | 谁还持有配置、Widget、音效或 StreamableHandle 的强引用 |

Asset Bundle 是按用途组织的加载资产集合；Chunk 是交付/分包组织，两者不是同一个概念。给软引用加 `AssetBundles="Client"` 不意味着自动建立完整 DLC 下载系统，也不保证所有调用都会按这个 Bundle 加载。参见 [Asset Management：Asset Bundles](https://dev.epicgames.com/documentation/unreal-engine/asset-management-in-unreal-engine)。

### Soft Reference 不是自动正确

- Soft Reference 避免对象被硬加载，但仍要保证 Cook 规则能把目标资产打包。
- `TSoftObjectPtr`/`TSoftClassPtr` 只存路径；使用前必须异步/同步加载并处理失败。
- Feature 停用时释放 `FStreamableHandle` 与强引用，才能实际回收内存。
- Blueprint 默认值、DataTable、材质、Widget 中隐蔽的硬引用都可能把资产拉回基础包。

### Chunk/DLC

通过 Primary Asset Rules 可以为资产设置 Priority、ChunkId、CookRule，并递归管理 Secondary Assets。详见 [Cooking Content and Creating Chunks](https://dev.epicgames.com/documentation/en-us/unreal-engine/cooking-content-and-creating-chunks-in-unreal-engine)。

上线前使用 Asset Audit/Reference Viewer 验证：

- 基础 Chunk 是否意外硬引用 Feature 内容；
- Feature 的所有二级资产是否进入相应 Chunk；
- 可选插件未安装时基础游戏能否启动；
- Feature 安装/挂载失败时是否有用户可理解的降级；
- Dedicated Server 是否排除了纯客户端高体积资产。

### 插件依赖

GFP 可以声明其他插件依赖。依赖图应保持有向无环，并区分：

- **Enabled**：构建/加载层依赖；
- **Activate with parent**：父 Feature Active 时依赖 Feature 是否也要 Active；
- **可选依赖**：不存在时应走替代方案而不是崩溃。

公开的 `FPluginReferenceDescriptor` 包含 Game Feature 依赖激活相关字段，见 [FPluginReferenceDescriptor](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Projects/FPluginReferenceDescriptor)。

### 可选 DLC 的边界与失败策略

“软引用”只降低直接加载耦合，不能替代依赖设计。若基础 C++ 模块直接包含可选插件头文件并链接其符号，资产引用再软也不能消除代码依赖。反过来，代码没有依赖，也仍可能被蓝图默认值和内容引用拉出隐式依赖。

GFP 本身不是任意平台的原生代码热更新框架。新增原生类、二进制兼容性、平台交付限制需要单独设计。先验证内容型可选包，再讨论代码型更新，不要把“Active/Inactive 能切换”当作“任意 Dynamic-Link Library（DLL，动态链接库）可安全替换”。

为缺包、版本不符、下载失败、挂载失败、资产加载失败分别给出可观察错误；必需玩法不满足条件时应明确阻止进入，可选外观失败则可以使用默认资源。禁止悄悄进入半初始化状态后再等随机空指针暴露问题。

### 目录示例

```text
Project/
├─ Source/
│  ├─ MyGameCore/                 # 稳定 Actor 基类、接口、Tag、Experience 协议
│  ├─ MyGameRuntime/              # 通用运行时系统
│  └─ MyGameEditor/               # 校验和编辑器工具
├─ Plugins/
│  ├─ Shared/
│  │  ├─ MyGameplayContracts/     # 稳定、轻量、无具体 Feature 反向依赖
│  │  └─ MyCommonUI/
│  └─ GameFeatures/
│     ├─ ShooterCore/
│     ├─ CaptureMode/
│     ├─ SeasonalEvent01/
│     └─ DashFeature/
└─ Config/
```

### 每个 Feature 的内部结构

```text
DashFeature/
├─ DashFeature.uplugin
├─ Source/
│  └─ DashFeature/
│     ├─ Public/                  # 尽量少；只暴露稳定契约
│     └─ Private/
└─ Content/
   ├─ DashFeature.uasset          # GameFeatureData
   ├─ Abilities/
   ├─ Input/
   ├─ UI/
   ├─ Data/
   └─ Tests/
```

### 功能边界判断

一个好的 Feature 应满足：

- 能用一句话描述业务能力；
- 停用后所有副作用可撤销；
- 核心工程不需要包含它的具体类头文件；
- 资产绝大部分位于自己的 Mount Point；
- 有明确的服务器/客户端职责；
- 依赖少且方向单一；
- 可以在自动化测试中单独激活/停用。

不要把每个小 Ability 都做成一个 GFP。通常一个完整玩法域/模式/赛季包是更合理粒度，内部再用 Component、Ability、Data Asset 细分。

---

## 沿实验现象排错与验证

验证沿着同一条链进行：激活结果 → 组件实例 → 初始化条件 → 输入与权威执行 → 清理记录。先根据现象定位断点，再做对照实验，不把所有问题都归因于加载时序。

这里保留故障检查和测试矩阵作为查阅工具；常规阅读不必从头背完清单。期望日志与实际观测必须分开记录。

### 沿调用链定位，不要一开始就到处加 Delay

```mermaid
flowchart TD
    A["功能没有效果"] --> B{"Feature 激活成功？"}
    B -->|否| C["检查发现、URL、策略、资源与错误结果"]
    B -->|是| D{"目标 Actor 上组件存在？"}
    D -->|否| E["检查 Receiver、类匹配、NetMode、Flags、请求存活"]
    D -->|是| F{"组件达到业务 Ready？"}
    F -->|否| G["记录被拒绝的具体条件与下次唤醒入口"]
    F -->|是| H{"输入 / 权威执行 / 表现链路正确？"}
    H -->|否| I["检查目标对象、网络角色和绑定记录"]
    H -->|是| J["检查玩法本身，而不是继续改插件加载"]
```

断点建议按目标版本源码定位以下入口：

1. Action 的 `OnGameFeatureActivating`：是否执行、Context 指向哪里？
2. `AddComponentRequest` / `AddExtensionHandler`：是否取得并保存有效 Handle？
3. Actor 的 Receiver 注册入口：Actor/World/GameInstance 是否正确？
4. 组件创建路径，例如 `CreateComponentOnInstance`：被哪项条件跳过？
5. Feature Component 的 `OnRegister` / `BeginPlay`：实例是否真的进入运行生命周期？
6. `CanChangeInitState`：是哪一个条件 false，而不是笼统记录“没 Ready”？
7. EndPlay / Deactivating：是谁先启动清理？

方法名只作为源码搜索入口；不要把私有函数写成项目稳定调用接口。

### 统一日志字段，让单进程 PIE 也能看清楚

建议每条关键日志至少记录：Feature/Action、Context 或激活代次、World 路径、Actor 路径、NetMode、LocalRole、当前阶段、目标阶段、拒绝原因。只打印 Actor 的短名字，在两个 PIE World 中很容易误认成同一个对象。

下面是**期望格式示意，不是本次实测输出**：

```text
[Dash][Gen=7][World=PIE_Client_1][Actor=Pawn_3]
  Spawned -> DataAvailable : blocked, ConfigReady=0
[Dash][Gen=7][World=PIE_Client_1][Actor=Pawn_3]
  ConfigLoadComplete : success, retry initialization
[Dash][Gen=7][World=PIE_Client_1][Actor=Pawn_3]
  Spawned -> DataAvailable : accepted
[Dash][Gen=7][World=PIE_Client_1][Actor=Pawn_3]
  Cleanup : InputBindings=2, Widgets=1, PendingLoad=0
```

高频日志使用可过滤的专用 Log Category，并在性能测试时控制级别。检查一次停用时，比较“建立了几项”和“释放了几项”，比肉眼确认 UI 消失更可靠。

### 调试手段

- **Window → Output Log**，按 `GameFeature`、`ModularGameplay`、插件名、Actor 名过滤。
- 在自定义 Action 的每个生命周期回调记录 Plugin、Context、World、NetMode。
- 在 Receiver Add/Remove、组件 BeginPlay/EndPlay 打印对象完整路径。
- 对 Init State 输出 Actor、FeatureName、Current、Desired，以及每个拒绝条件。
- `UGameFrameworkComponentManager` 提供 `DumpGameFrameworkComponentManagers()` 静态调试入口；是否暴露为控制台命令取决于引擎版本，可直接在调试代码中调用。API 见 [Component Manager](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponentManager)。
- 使用 Reference Viewer、Asset Audit、Size Map 检查依赖和 Cook。

### Feature Active，但组件没有添加

依次检查：

1. Actor 是否真的调用 `AddReceiver`。
2. Actor 是否在 `EndPlay` 前被意外 `RemoveReceiver`。
3. `ActorClass` 是否为具体且正确的父类；不能使用 `AActor`。
4. 实际 Actor 是否是该类/派生类。
5. Client/Server 标记是否覆盖当前 NetMode。
6. Component Class 是否可加载，所在插件/模块是否依赖正确。
7. Feature 是否真正到 `Active`，而非仅 `Registered/Loaded`。
8. `GameFeatureData` 是否在插件根内容中且被正确识别。
9. 首次创建 `GameFeatureData` 后是否需要重启一次编辑器。
10. 是否因 `AddUnique`/`AddIfNotChild` 已有组件而跳过。

### 组件添加后立刻消失

- 请求 Handle 只存在于局部变量，函数结束即释放。
- 多 World 数据存储被后一次激活覆盖。
- Feature 状态立即回退或 Action 校验失败。
- Receiver Actor 触发 EndPlay/Travel。

### 自定义事件偶发丢失

Extension Event 不保存历史。解决方式：

- Handler 注册后主动检查当前条件；
- 让操作幂等，并同时响应 `ExtensionAdded` 与自定义事件；
- 需要历史语义时改用 Init State。

### Init State 卡住

- 全局 Tag 没有注册，或注册顺序错误。
- `CanChangeInitState` 的某个条件永远为 false。
- 条件变化的 `OnRep`/异步回调没有再次 `CheckDefaultInitialization`。
- FeatureName 拼写不一致。
- 依赖组件没有 `RegisterInitStateFeature`。
- 等待“所有 Feature”时把自己算进去，未正确传 `ExcludingFeature`。
- 客户端等待服务器专属对象/组件，因此永远不会满足。
- 在 `HandleChangeInitState` 中产生递归/重复副作用。

### PIE 一次正常，第二次异常

- Receiver 未 Remove。
- 静态/全局数组保存了旧 World UObject。
- Delegate Handle 未解除。
- Request Handle 的所有权跨 PIE 泄漏。
- 自定义 Action 没有按 Context/GameInstance 分组。

### 打包后找不到 Feature 或资源

- Primary Asset Scan 未覆盖路径。
- Soft Reference 目标未 Cook。
- Plugin 未包含内容或目标平台被过滤。
- Chunk 未安装/挂载。
- 基础包依赖了 Feature 类，但 Feature 插件不可用。
- 大小写路径问题在 Windows 编辑器中未暴露，却在目标平台失败。

### 停用后崩溃

- 外部系统缓存动态组件裸指针。
- Timer、Async、Delegate、Input Binding 仍回调已销毁对象。
- Ability/Effect/AttributeSet 未按授予 Handle 撤销。
- Widget/Subsystem 持有 Feature 资产强引用。
- Deactivation 未等待必要异步清理。

### 三个故障注入练习

| 故意制造的问题 | 预期现象 | 定位证据 | 修复 |
|---|---|---|---|
| 将请求 Handle 只放局部变量 | 请求很快失效，组件可能立即移除 | Activate 返回后出现清理日志 | 放到生命周期正确的运行记录 |
| 配置供应后不调用检查 | 条件已 true，仍停在 Spawned | 没有新的 Check 入口日志 | 从真正的数据变化入口重新检查 |
| 注册输入时只处理自定义事件 | Feature 后激活时输入缺失 | 输入就绪事件早于 Handler 注册 | ExtensionAdded 时检查现状并幂等补绑 |

故障注入应在实验项目/测试配置中做，不把故意错误混进正式工程。修复后重复反向到达顺序，证明问题是机制性解决，而不是碰巧时序改变。

### 把检查清单变成可执行测试

至少保存一张专用测试地图和一个可激活/停用 Feature 的测试入口。每次测试都等待异步完成条件，并设置项目可解释的超时；超时表示失败，不以固定 Delay 充当初始化成功证明。

| 用例 | 操作步骤 | 可观察断言 |
|---|---|---|
| 已有 Actor | Loaded → Spawn → Active | 激活完成后目标组件数量恰为 1 |
| 未来 Actor | Active 完成 → Spawn | 新 Actor 获得组件，既有 Actor 不增加第二份 |
| 共享请求 | 同类对分别申请 A/B → 释放 A → 释放 B | 数量依次为 1、1、0 |
| 循环启停 | 激活并等待 → 停用并等待，重复若干轮 | 每轮绑定/资源计数回到基线 |
| 异步迟到 | 人为控制测试加载回调 → 停用 → 放行旧回调 | 不新增组件、Widget 或绑定 |
| Late Join | 先启动玩法，再加入客户端 | 新客户端从当前配置恢复，不依赖历史事件 |
| 输入目标替换 | 切换 Pawn/Controller/InputComponent | 旧目标无绑定，新目标仅一份 |
| 缺包 | 使用不含可选内容的独立打包测试环境 | 进入定义好的失败/降级流程，不崩溃 |

“组件数量恰为 1”的用例前提是没有手工预置该组件、没有其他 Feature 请求同一组件。若有共享请求，停用一个 Feature 后组件仍在可能完全正确；测试应同时查看请求所有权，而不是统一断言停用后为 0。

### 自动化的分层，而不是一上来全跑联网

- **纯逻辑层**：测试请求代次、项目引用所有权、重复回执、失败策略。
- **World 功能层**：使用 UE Functional Test/Automation 驱动测试地图，检查 Actor、组件与绑定记录。
- **多人层**：独立服务器和客户端进程，覆盖延迟、丢包、断线与 Late Join；不要只靠单进程 PIE。
- **交付层**：打包产物中实际发现、挂载、加载和停用，验证目标平台内容。

断言应该绑定业务可观察结果，不依赖某个私有容器布局。测试没有通过之前，文档里的实现只能称为示例，不能升级为“已验证模板”。

### 自动化测试矩阵

| 场景 | 必测断言 |
|---|---|
| Feature 先 Active，后 Spawn Actor | 组件存在且仅一份 |
| Actor 先 Spawn，后 Active Feature | 已存在 Actor 被补加组件 |
| Active → Deactivate | 动态组件与所有副作用清理 |
| Active → Deactivate → Active | 无重复 Delegate/Input/Ability |
| 两个请求方请求同一组件 | 一方释放时组件仍在，最后一方释放才移除 |
| Listen Server | Authority 与本地玩家分支都正确 |
| Dedicated Server | 无 UI/Input 组件，规则组件正常 |
| Remote Client | `OnRep` 推动 Init State，无 Delay |
| Late Join | Feature 与 Experience 同步后正确 Ready |
| Pawn Respawn | 旧 Pawn 清理，新 Pawn 重新初始化 |
| Seamless Travel | 旧 World 无泄漏，新 World 正确应用 |
| Missing optional DLC | 可预期失败并降级，不崩溃 |
| Packaged build | 资源被 Cook，插件可发现/挂载 |

### 性能原则

- Component Manager 消除了每帧全局遍历需求；不要再用 Tick 搜索 Feature Component。
- Feature Component 默认关闭 Tick，只在确实需要时启用。
- 使用事件/Init State 推进，不用 Tick 轮询复制引用。
- 避免大量细粒度 GFP；插件状态切换、资产扫描和挂载都有成本。
- Feature 激活时批量异步加载，避免游戏过程中零散同步加载造成卡顿。
- 停用时释放 Streamable Handle、动态材质、Widget、音频和大资产强引用。
- Dedicated Server 排除客户端专属内容与 Action。

### 性能测量应回答什么

| 关注项 | 测量边界 | 需要区分 |
|---|---|---|
| 首次激活耗时 | 请求发起到所需业务 Ready | Input/Output（IO，输入/输出）、资产加载、Action 应用、组件初始化 |
| 批量注入成本 | 多 Actor 场景的一次激活 | 类扫描、构造/注册、BeginPlay 中的业务工作 |
| 稳态成本 | Ready 后正常运行 | 是否引入不必要 Tick、轮询和广播 |
| 停用后内存 | 释放后并经过适当 GC 的稳定时刻 | 缓存、共享资产、强引用与真实泄漏 |

使用 Unreal Insights/Memory Insights 等项目可用工具看实际数据，不把“采用 Modular Gameplay”当成天然性能优化。软引用、异步加载和关闭 Tick 各解决不同问题；在大量 Actor 上执行昂贵 BeginPlay，仍可能造成主线程卡顿。

### 上线前检查表

- [ ] 固定 UE 小版本并确认插件的 Beta/Experimental 支持状态。
- [ ] 所有 Receiver Add/Remove 对称。
- [ ] 所有 Request/Delegate Handle 有明确 Owner。
- [ ] 所有 Feature Action 可重入且可完整撤销。
- [ ] Feature 选择协议在服务器权威，客户端只解析白名单 ID。
- [ ] 所有 Init State false→true 条件都有触发再次检查的回调。
- [ ] 无 Delay 驱动关键初始化。
- [ ] 所有动态组件外部引用使用弱引用或生命周期通知。
- [ ] Client/Server/Dedicated Server 内容拆分正确。
- [ ] Asset Audit 未发现 Core → Optional Feature 的意外硬引用。
- [ ] Cook/Chunk/DLC 安装与失败路径均通过测试。
- [ ] Active/Deactivate 循环压力测试无泄漏和重复绑定。

---

## 附录：概念边界与类型定位

需要比较 Module、Plugin、GFP、GAS，或定位某个类型属于引擎还是示例项目时，再查本附录。它们支持正文的问题，不作为理解最小实验的前置术语考试。

### 一页理解

UE5 中通常所说的 **Modular Gameplay** 不是一个单独的“万能模块化系统”，而是两套相互配合的能力：

1. **Modular Gameplay 插件**：解决“运行时怎样扩展已经存在或未来生成的 Gameplay Framework Actor，以及多个组件怎样安全地完成初始化”。核心是 `UGameFrameworkComponentManager`。
2. **Game Features 插件**：解决“一个玩法功能如何作为插件被注册、加载、激活、停用和卸载”。核心是 `UGameFeaturesSubsystem`、`UGameFeatureData` 和 `UGameFeatureAction`。

最典型的数据流如下：

```mermaid
flowchart LR
    A["Game Feature Plugin"] --> B["GameFeatureData"]
    B --> C["GameFeatureAction_AddComponents"]
    C --> D["UGameFrameworkComponentManager"]
    E["可扩展 Actor / Receiver"] --> D
    D --> F["动态创建 Feature Component"]
    F --> G["Init State 协调依赖"]
    G --> H["Gameplay Ready"]
```

一句话概括：

> Game Features 决定“功能何时存在”，Modular Gameplay 决定“功能怎样接入 Actor 并安全变为可用”。

### 最重要的五条规则

1. **Actor 必须主动注册为 Receiver**，`Add Components` 不会神奇地修改任意 Actor。
2. **保存返回的 Request Handle**。组件请求 Handle 释放后撤销请求，最后一个相同请求撤销时才移除相应受管理组件；Extension Handler Handle 释放后解除处理器，其创建的 UI、输入等业务副作用仍需回调中的清理逻辑撤销。
3. **Extension Event 是瞬时事件，不保存历史**；需要“晚订阅仍能看到结果”时，应使用 Init State 或自己保存状态。
4. **Init State 使用当前 GameInstance 内共享的有序阶段定义，每个 Actor 的每个 Feature 分别保存当前状态**。推荐用于初始化，不用于战斗、死亡、回合等循环业务；“单调推进”是项目使用约定，不是管理器强制禁止回退。
5. **Game Feature 激活不是网络复制**；服务器和客户端必须通过项目自己的会话/Experience 协议选择并激活一致的功能集合。

### 从一个需求反推工具，而不是先套框架

假设角色需要冲刺：如果所有模式始终都有冲刺，在角色上放一个普通组件即可。如果只有竞速模式允许冲刺，且要给已经存在和后来出生的角色统一接入，可引入 Component Manager。如果竞速还包含独立的输入、UI、配置和资产，希望整体启停，再将它组织为 GFP。最后，只有在组件需要等待复制引用、其他功能或异步配置时，才引入 Init State。

```mermaid
flowchart TD
    A["角色需要冲刺"] --> B{"所有模式始终需要？"}
    B -->|是| C["普通组件组合"]
    B -->|否| D["需要按模式给已有及未来角色扩展"]
    D --> E["Component Manager：请求与 Receiver"]
    E --> F{"还要整体管理输入、UI、资源？"}
    F -->|是| G["Game Feature Plugin + Actions"]
    F -->|否| H["由项目系统直接持有请求"]
    G --> I{"初始化有跨对象依赖？"}
    H --> I
    I -->|有| J["Init State 协调条件与通知"]
    I -->|没有| K["普通组件生命周期即可"]
```

**图解重点：**这几种工具可以组合，但没有“用了 GFP 就必须使用 GAS/Experience/四阶段 Init State”的要求。复杂度应由真实需求增加。

### 容易混淆的概念

| 概念 | 解决的问题 | 生命周期/粒度 | 是否可动态启停 |
|---|---|---|---|
| UE Module | C++ 编译与链接边界 | DLL/静态链接单元 | 一般不用于随玩法频繁启停 |
| 普通 UE Plugin | 代码与内容的交付/依赖边界 | 工程或引擎插件 | 通常在启动时启用 |
| Game Feature Plugin（GFP） | 独立玩法功能的注册、加载、激活、停用 | 可独立管理的功能插件 | 是 |
| Actor Component | 将行为与数据组合到 Actor | 单个 Actor 实例 | 可动态创建/销毁 |
| Modular Gameplay | Receiver、组件请求、扩展事件、初始化协调 | GameInstance + Actor | 是 |
| GAS | Ability、Effect、Attribute、Tag 等玩法执行模型 | Actor/Ability System | 能力可动态授予/回收 |
| Gameplay Tags | 稳定、可查询的语义标识 | 全局注册的标签 | 值可动态变化 |

Modular Gameplay 与 GAS 是互补关系而非替代关系：前者负责“把能力承载组件接到正确 Actor 上并协调初始化”，后者负责“能力如何授权、预测、执行、结算和复制”。

### 适合使用的场景

- 多个游戏模式共享核心角色，但按模式添加不同能力、输入、UI、计分和交互。
- 赛季、活动、DLC、可选内容或热更新式内容需要独立装载。
- 大型多人项目中，Pawn、PlayerState、Controller、Input、ASC 的复制到达顺序不固定，需要消除初始化竞态。
- 多团队并行开发，希望功能以插件边界隔离，减少主工程反向依赖。
- 需要对已经生成的 Actor 和未来生成的 Actor 应用相同扩展。
- 需要在 PIE、多 World、客户端/服务器环境中按上下文挂载不同逻辑。

### 不适合或不必使用的场景

- 很小且不会动态变化的单机项目，普通组件组合已经足够。
- 只想把代码分文件或加快编译：应先考虑普通 UE Module。
- 需要表达角色“Idle → Attack → Dead → Respawn”的循环状态：使用 Gameplay Tags、StateTree、GAS、动画状态机或项目状态机。
- 希望在运行时真正卸载任意含原生 C++ 类的模块并消除所有对象引用：这比“停用 Game Feature Action”复杂得多，不能把停用等同于彻底卸载代码。

### 引擎自带 Modular Gameplay

路径通常为：

```text
Engine/Plugins/Runtime/ModularGameplay/
└─ Source/ModularGameplay/
   ├─ Public/Components/
   └─ Private/Components/
```

核心类型：

| 类型 | 作用 |
|---|---|
| `UGameFrameworkComponentManager` | Receiver、组件请求、扩展事件、Actor Feature Init State 的中心管理器 |
| `FComponentRequestHandle` | 通过 Resource Acquisition Is Initialization（RAII，资源获取即初始化）与引用生命周期维持组件请求或 Handler 注册 |
| `UGameFrameworkComponent` | 面向 Gameplay Framework Actor 的基础组件 |
| `UControllerComponent` | 面向 `AController`，提供 Controller/PlayerController 常用访问和事件入口 |
| `UGameStateComponent` | 面向 `AGameStateBase` |
| `UPawnComponent` | 面向 `APawn`，提供 Pawn/Controller/PlayerState 等访问 |
| `UPlayerStateComponent` | 面向 `APlayerState` |
| `UGameFrameworkInitStateInterface` / `IGameFrameworkInitStateInterface` | 简化 Init State 接入的接口 |
| `FActorInitStateChangedParams` | Init State 变化回调参数 |
| `EGameFrameworkAddComponentFlags` | 控制动态组件创建策略 |

官方 API 总览：[ModularGameplay module](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay)。

### 引擎自带 Game Features

路径通常为：

```text
Engine/Plugins/Runtime/GameFeatures/
└─ Source/
   ├─ GameFeatures/
   └─ GameFeaturesEditor/
```

核心类型：

| 类型 | 作用 |
|---|---|
| `UGameFeaturesSubsystem` | Engine 级 Feature Plugin 管理器 |
| `UGameFeatureData` | 一个 Feature 的 Actions 和要扫描的 Primary Asset 类型 |
| `UGameFeatureAction` | 注册、加载、激活、停用、卸载阶段的可扩展操作基类 |
| `UGameFeatureAction_AddComponents` | 激活后向 Component Manager 提交 Actor→Component 请求 |
| `FGameFeatureComponentEntry` | ActorClass、ComponentClass、客户端/服务器标记和 AdditionFlags |
| `UGameFeatureAction_AddCheats` | 注册 Cheat Manager Extension；Shipping 中无 Cheat Manager |
| `UGameFeatureAction_DataRegistry` | 增加 Data Registry |
| `UGameFeatureAction_DataRegistrySource` | 向 Registry 增加数据源 |
| `UGameFeatureAction_AddWorldPartitionContent` | 增加 World Partition/External Data Layer 内容 |
| `UGameFeaturesProjectPolicies` | 项目级 Feature 发现、许可和启动策略扩展点 |

`UGameFeatureData` 继承 `UPrimaryDataAsset`，因此与 Asset Manager、Asset Bundle、Cook/Chunk 管理天然相连。参见 [UGameFeatureData API](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeatureData)。

### Lyra 的 ModularGameplayActors 不是通用引擎基类

Lyra 使用了一个项目/示例插件 `ModularGameplayActors`，其中常见类型包括：

- `AModularCharacter`
- `AModularPawn`
- `AModularPlayerController`
- `AModularAIController`
- `AModularPlayerState`
- `AModularGameModeBase` / `AModularGameMode`
- `AModularGameStateBase` / `AModularGameState`

它们的主要价值是把 Receiver 注册、移除以及部分 Gameplay Framework 事件转发做成可复用基类。**空白 UE 工程不应假定这些类存在**。可选方案：

1. 从与项目引擎版本匹配的 Lyra 中迁移该插件并维护它；
2. 在项目自己的 Actor 基类中实现几行 Receiver 注册代码；
3. 只对确实需要扩展的 Actor 做最小接入。

通常方案 2 最透明、依赖最少。

---

## 附录：接入步骤与完整代码

本附录保存编辑器分步设置、完整代码和结构模板。主线中已经使用蓝图完成最小注入实验；这里的 C++ 路线是替代或进阶实现，不要求把两套同名类重复添加到工程。

所有代码继续保留原有验证边界：未本地编译、运行 PIE 或打包。复制前先确认模块、引擎版本、依赖和未提供的项目实现者。

### 从零搭建：编辑器与 C++ 完整流程

以下示例目标：创建一个 `DashFeature`，激活后给 `AMyGameCharacter` 添加 `UDashFeatureComponent`。

### 启用插件

1. **Edit → Plugins**。
2. 搜索并启用 **Game Features** 与 **Modular Gameplay**。
3. 按提示重启编辑器。
4. 若要集成 GAS，再启用 Gameplay Abilities；不要仅为了 Modular Gameplay 强制引入 GAS。

### 让目标 Actor 可扩展

在项目基础角色中加入 [[#Receiver 注册的最佳生命周期]] 中的 `PreInitializeComponents` / `EndPlay` 对称注册。若目标是 PlayerState、GameState、Controller，同理在对应项目基类中接入。

### 创建 Feature Plugin

1. **Edit → Plugins → Add**。
2. 蓝图路线选择 **Game Feature (Content Only)**；C++ 路线选择当前版本提供的带代码模板，或为生成的 GFP 显式添加 Runtime 模块。Content Only 不会凭空拥有后文的 Source、Build.cs 和导出宏。
3. 名称设为 `DashFeature`。
4. 确认位于：

```text
ProjectRoot/Plugins/GameFeatures/DashFeature/
```

5. 打开 Content Browser 的 **Show Plugin Content**。
6. 在插件内容根目录创建 `GameFeatureData`，通常命名为 `DashFeature`。

官方说明首次新建 `GameFeatureData` 后如果 Action 不工作，可能需要重启一次编辑器；后续修改一般不需要。完整步骤见 [Game Features and Modular Gameplay](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-features-and-modular-gameplay-in-unreal-engine)。

### 创建 Feature Component

组件应放在 Feature Plugin 自己的模块/内容中，并尽量包含该功能的全部状态与行为：

```cpp
UCLASS(ClassGroup=(GameFeature), BlueprintType, Blueprintable,
       meta=(BlueprintSpawnableComponent))
class DASHFEATURE_API UDashFeatureComponent : public UPawnComponent
{
    GENERATED_BODY()

public:
    UDashFeatureComponent(const FObjectInitializer& ObjectInitializer);

protected:
    virtual void BeginPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;
};
```

若该组件要复制：

```cpp
UDashFeatureComponent::UDashFeatureComponent(const FObjectInitializer& ObjectInitializer)
    : Super(ObjectInitializer)
{
    SetIsReplicatedByDefault(true);
    PrimaryComponentTick.bCanEverTick = false;
}
```

是否复制取决于数据归属。仅本地输入/UI 组件不应为了“方便”开启复制。

### 配置 Add Components Action

打开 `DashFeature` 的 `GameFeatureData`：

1. Actions 数组增加 **Add Components**。
2. Component List 增加一项。
3. Actor Class：`AMyGameCharacter` 或其最窄公共基类。
4. Component Class：`UDashFeatureComponent` 或其 Blueprint 子类。
5. 根据逻辑勾选 Client/Server。
6. Addition Flags 通常从 `AddUnique` 开始。

### 设置并测试 Feature 状态

- 在插件/Game Feature 管理界面将 Feature 激活，或通过项目 Experience 流程激活。
- PIE 前后测试两种顺序：先有 Feature 后 Spawn；先 Spawn 再激活 Feature。
- 停用时确认组件、输入、Delegate、Widget、Ability 全部移除。
- 再次激活，确认没有重复绑定。

### C++ 模块依赖

宿主模块仅接 Receiver 时，`.Build.cs` 常见依赖：

```csharp
PublicDependencyModuleNames.AddRange(new string[]
{
    "Core",
    "CoreUObject",
    "Engine",
    "GameplayTags",
    "ModularGameplay"
});
```

自定义 Game Feature Action 的模块再加入：

```csharp
PrivateDependencyModuleNames.AddRange(new string[]
{
    "GameFeatures"
});
```

若公共头文件暴露了某模块类型，就应放入 `PublicDependencyModuleNames`；仅 `.cpp` 使用则优先 Private。

### `.uplugin` 示例（以模板生成结果为准）

```json
{
  "FileVersion": 3,
  "Version": 1,
  "VersionName": "1.0",
  "FriendlyName": "Dash Feature",
  "Category": "Game Features",
  "CanContainContent": true,
  "ExplicitlyLoaded": true,
  "BuiltInInitialFeatureState": "Registered",
  "Modules": [
    {
      "Name": "DashFeature",
      "Type": "Runtime",
      "LoadingPhase": "Default"
    }
  ],
  "Plugins": [
    { "Name": "GameFeatures", "Enabled": true },
    { "Name": "ModularGameplay", "Enabled": true }
  ]
}
```

字段会随版本与模板变化，尤其是初始状态/显式加载设置。最安全的做法是由当前引擎版本的 Game Feature Wizard 生成，再做最小修改。

### 实验 B：将日志组件替换为最小 C++ 冲刺组件

这一版只验证**单机玩法效果**，不实现网络预测、GAS 或正式输入框架。用它替换[[#创建 Feature Component]]的骨架，不要重复声明同一个类。模块名必须是 `DashFeature`，否则要同步修改 Build.cs、模块入口与导出宏。

```text
Plugins/GameFeatures/DashFeature/
├─ DashFeature.uplugin                 # 参见插件描述示例，实际字段以向导为准
├─ Source/DashFeature/
│  ├─ DashFeature.Build.cs
│  ├─ Public/DashFeatureComponent.h
│  ├─ Private/DashFeatureComponent.cpp
│  └─ Private/DashFeatureModule.cpp
└─ Content/
   ├─ DashFeature.uasset
   └─ Components/BP_DashFeatureComponent.uasset
```

```csharp
// DashFeature.Build.cs
using UnrealBuildTool;

public class DashFeature : ModuleRules
{
    public DashFeature(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[]
        {
            "Core", "CoreUObject", "Engine", "ModularGameplay"
        });
    }
}
```

本模块只实现组件，未直接使用 GameFeatures 的 C++ 类型，所以不因“属于 GFP”就盲目添加 GameFeatures 模块依赖；插件描述中的依赖与 C++ 编译依赖是两件事。

```cpp
// Private/DashFeatureModule.cpp
#include "Modules/ModuleManager.h"
IMPLEMENT_MODULE(FDefaultModuleImpl, DashFeature)
```

```cpp
// Public/DashFeatureComponent.h
#pragma once
#include "CoreMinimal.h"
#include "Components/PawnComponent.h"
#include "DashFeatureComponent.generated.h"

UCLASS(Blueprintable, ClassGroup=(GameFeature),
       meta=(BlueprintSpawnableComponent))
class DASHFEATURE_API UDashFeatureComponent : public UPawnComponent
{
    GENERATED_BODY()
public:
    UDashFeatureComponent(const FObjectInitializer& ObjectInitializer);

    UFUNCTION(BlueprintCallable, Category="Dash")
    bool TryDash();

protected:
    virtual void BeginPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type Reason) override;

    UPROPERTY(EditDefaultsOnly, Category="Dash", meta=(ClampMin="0"))
    float DashSpeed = 1200.0f;

    UPROPERTY(EditDefaultsOnly, Category="Dash", meta=(ClampMin="0"))
    float CooldownSeconds = 1.0f;

private:
    bool bAcceptingRequests = false;
    double NextAllowedTime = 0.0;
};
```

```cpp
// Private/DashFeatureComponent.cpp
#include "DashFeatureComponent.h"
#include "Engine/World.h"
#include "GameFramework/Character.h"

UDashFeatureComponent::UDashFeatureComponent(const FObjectInitializer& ObjectInitializer)
    : Super(ObjectInitializer)
{
    PrimaryComponentTick.bCanEverTick = false;
    SetIsReplicatedByDefault(false);
}

void UDashFeatureComponent::BeginPlay()
{
    Super::BeginPlay();
    bAcceptingRequests = true;
    UE_LOG(LogTemp, Log, TEXT("Dash Attached: %s"), *GetPathNameSafe(GetOwner()));
}

bool UDashFeatureComponent::TryDash()
{
    ACharacter* Character = Cast<ACharacter>(GetOwner());
    UWorld* World = GetWorld();
    if (!bAcceptingRequests || !Character || !World ||
        World->GetNetMode() != NM_Standalone)
    {
        return false; // 本实验刻意拒绝联网运行，避免误用为网络冲刺实现。
    }
    const double Now = World->GetTimeSeconds();
    if (Now < NextAllowedTime)
    {
        return false;
    }
    Character->LaunchCharacter(Character->GetActorForwardVector() * DashSpeed,
                               true, false);
    NextAllowedTime = Now + CooldownSeconds;
    return true;
}

void UDashFeatureComponent::EndPlay(const EEndPlayReason::Type Reason)
{
    bAcceptingRequests = false;
    UE_LOG(LogTemp, Log, TEXT("Dash Detached: %s"), *GetPathNameSafe(GetOwner()));
    Super::EndPlay(Reason);
}
```

编译后，将 BP_DashFeatureComponent 的父类换为该原生组件，或直接在 GFD 中选择原生类。最简单的效果测试是在**插件内的测试蓝图**中对自己的组件调用 TryDash；使用实验地图按钮/调试输入驱动，不在宿主正式角色中硬引用该类型。BeginPlay 中调用一次也能观察速度变化，但它只用于演示，不是正式输入方案。

这份代码没有异步任务、Timer、输入绑定，因此清理只有停止接收请求。已经产生的角色速度是一次玩法结果，**停用不是时间倒流**，不会撤销已完成的冲刺位移。以后增加外部资源时，必须扩充清理记录。正式联机实现不能直接删除 NetMode 判断就上线，见[[#换成多人游戏后哪里不同]]。

### 带跨 Feature 依赖的 Init State 组件结构模板

以下是结构模板，项目需替换 API 导出宏、Tag 定义和数据条件：

> 此模板用于解释“依赖另一个 Feature”的结构，**不是独立可编译样例**：要求存在名为 PawnExtension 的 Implementer，并补全 IsRequiredDataAvailable。接口的 const/非 const 签名在不同版本资料中存在差异，复制前逐项对照本地 `GameFrameworkInitStateInterface.h`；不要只修改 override 关键字来掩盖签名不匹配。

```cpp
// MyPawnFeatureComponent.h
#pragma once

#include "Components/PawnComponent.h"
#include "Components/GameFrameworkInitStateInterface.h"
#include "MyPawnFeatureComponent.generated.h"

UCLASS(Blueprintable, meta=(BlueprintSpawnableComponent))
class MYGAME_API UMyPawnFeatureComponent
    : public UPawnComponent
    , public IGameFrameworkInitStateInterface
{
    GENERATED_BODY()

public:
    virtual FName GetFeatureName() const override;
    virtual bool CanChangeInitState(
        UGameFrameworkComponentManager* Manager,
        FGameplayTag CurrentState,
        FGameplayTag DesiredState) const override;
    virtual void HandleChangeInitState(
        UGameFrameworkComponentManager* Manager,
        FGameplayTag CurrentState,
        FGameplayTag DesiredState) override;
    virtual void CheckDefaultInitialization() override;
    virtual void OnActorInitStateChanged(
        const FActorInitStateChangedParams& Params) override;

protected:
    virtual void OnRegister() override;
    virtual void BeginPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

    bool IsRequiredDataAvailable() const;
    bool bRuntimeBindingsCreated = false;
};
```

```cpp
// MyPawnFeatureComponent.cpp
#include "MyPawnFeatureComponent.h"
#include "Components/GameFrameworkComponentManager.h"
#include "MyInitStateTags.h"

namespace MyPawnFeature
{
    static const FName NAME_ActorFeature(TEXT("MyPawnFeature"));
}

FName UMyPawnFeatureComponent::GetFeatureName() const
{
    return MyPawnFeature::NAME_ActorFeature;
}

void UMyPawnFeatureComponent::OnRegister()
{
    Super::OnRegister();
    RegisterInitStateFeature();
}

void UMyPawnFeatureComponent::BeginPlay()
{
    Super::BeginPlay();

    // 依赖另一个 Feature 时监听它；RequiredState 为空可监听全部变化。
    BindOnActorInitStateChanged(
        TEXT("PawnExtension"),
        FGameplayTag(),
        false);

    CheckDefaultInitialization();
}

void UMyPawnFeatureComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
    // 先撤销本组件建立的外部绑定/能力/输入，再注销状态。
    bRuntimeBindingsCreated = false;
    UnregisterInitStateFeature();
    Super::EndPlay(EndPlayReason);
}

bool UMyPawnFeatureComponent::CanChangeInitState(
    UGameFrameworkComponentManager* Manager,
    FGameplayTag CurrentState,
    FGameplayTag DesiredState) const
{
    if (!CurrentState.IsValid() && DesiredState == TAG_InitState_Spawned)
    {
        return GetPawn<APawn>() != nullptr;
    }

    if (CurrentState == TAG_InitState_Spawned &&
        DesiredState == TAG_InitState_DataAvailable)
    {
        return IsRequiredDataAvailable();
    }

    if (CurrentState == TAG_InitState_DataAvailable &&
        DesiredState == TAG_InitState_DataInitialized)
    {
        return Manager->HasFeatureReachedInitState(
            GetOwningActor(),
            TEXT("PawnExtension"),
            TAG_InitState_DataInitialized);
    }

    if (CurrentState == TAG_InitState_DataInitialized &&
        DesiredState == TAG_InitState_GameplayReady)
    {
        return true;
    }

    return false;
}

void UMyPawnFeatureComponent::HandleChangeInitState(
    UGameFrameworkComponentManager* Manager,
    FGameplayTag CurrentState,
    FGameplayTag DesiredState)
{
    if (DesiredState == TAG_InitState_DataInitialized && !bRuntimeBindingsCreated)
    {
        // 在这里执行一次性初始化：绑定输入、授予能力、初始化数据等。
        bRuntimeBindingsCreated = true;
    }
}

void UMyPawnFeatureComponent::CheckDefaultInitialization()
{
    static const TArray<FGameplayTag> StateChain =
    {
        TAG_InitState_Spawned,
        TAG_InitState_DataAvailable,
        TAG_InitState_DataInitialized,
        TAG_InitState_GameplayReady
    };

    ContinueInitStateChain(StateChain);
}

void UMyPawnFeatureComponent::OnActorInitStateChanged(
    const FActorInitStateChangedParams& Params)
{
    CheckDefaultInitialization();
}
```

应在所有可能让 `IsRequiredDataAvailable()` 从 false 变 true 的位置调用 `CheckDefaultInitialization()`：

```cpp
void UMyPawnFeatureComponent::OnRep_ConfigData()
{
    CheckDefaultInitialization();
}

void UMyPawnFeatureComponent::HandleControllerChanged()
{
    CheckDefaultInitialization();
}

void UMyPawnFeatureComponent::OnAsyncAssetLoaded()
{
    CheckDefaultInitialization();
}
```

### 基本类结构

```cpp
UCLASS(Meta=(DisplayName="Add My Feature Bindings"))
class MYGAMEFEATURE_API UGameFeatureAction_AddMyBindings
    : public UGameFeatureAction
{
    GENERATED_BODY()

public:
    virtual void OnGameFeatureRegistering() override;
    virtual void OnGameFeatureActivating(
        FGameFeatureActivatingContext& Context) override;
    virtual void OnGameFeatureDeactivating(
        FGameFeatureDeactivatingContext& Context) override;
    virtual void OnGameFeatureUnregistering() override;

private:
    // 实际项目应按 FGameFeatureStateChangeContext / GameInstance 保存。
    struct FPerContextData
    {
        TArray<TSharedPtr<FComponentRequestHandle>> ExtensionHandles;
        TArray<TWeakObjectPtr<UObject>> CreatedObjects;
    };
};
```

### 先实现一个可审查的 Action：按上下文观察 Character

下面实现一个职责刻意缩小的实验 Action：**不创建组件、不改输入，只给已注册 Receiver 的 Character 建立/撤销一条观察记录并打印日志**。它用于验证 Context 隔离、后创建的 GameInstance、既有/未来 Actor、重复事件和清理；确认这些正确后，再把记录扩展为业务资源。

与[[#基本类结构]]不同，这是包含头文件与实现的实验实现，不使用 Lyra 的 WorldActionBase。仍未本地编译，尤其要核对目标版本的 Context 哈希支持、委托签名及 include 路径。放在 `DashFeature` 模块，并在 PublicDependencyModuleNames 中增加 `GameFeatures`（公共头文件暴露其类型）。

```cpp
// Public/GameFeatureAction_ObserveCharacters.h
#pragma once
#include "CoreMinimal.h"
#include "GameFeatureAction.h"
#include "GameFeaturesSubsystem.h"
#include "GameFeatureAction_ObserveCharacters.generated.h"

class UGameInstance;

UCLASS(meta=(DisplayName="Observe Receiver Characters (Test)"))
class DASHFEATURE_API UGameFeatureAction_ObserveCharacters : public UGameFeatureAction
{
    GENERATED_BODY()
public:
    virtual void OnGameFeatureActivating(FGameFeatureActivatingContext& Context) override;
    virtual void OnGameFeatureDeactivating(FGameFeatureDeactivatingContext& Context) override;
    virtual void OnGameFeatureUnregistering() override;

private:
    struct FRunData;
    TMap<FGameFeatureStateChangeContext, TSharedPtr<FRunData>> Runs;
    FDelegateHandle GameInstanceStartedHandle;

    void HandleGameInstanceStarted(UGameInstance* GameInstance);
    void AttachToGameInstance(UGameInstance* GameInstance,
        const FGameFeatureStateChangeContext& Context,
        const TSharedPtr<FRunData>& Run);
    void StopRun(const TSharedPtr<FRunData>& Run);
};
```

```cpp
// Private/GameFeatureAction_ObserveCharacters.cpp
#include "GameFeatureAction_ObserveCharacters.h"
#include "Components/GameFrameworkComponentManager.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "GameFramework/Character.h"

struct UGameFeatureAction_ObserveCharacters::FRunData
{
    bool bStopping = false;
    TMap<TWeakObjectPtr<UGameInstance>, TSharedPtr<FComponentRequestHandle>> Requests;
    TSet<TWeakObjectPtr<AActor>> ObservedActors;
};

void UGameFeatureAction_ObserveCharacters::OnGameFeatureActivating(
    FGameFeatureActivatingContext& Context)
{
    Super::OnGameFeatureActivating(Context);
    const FGameFeatureStateChangeContext Key = Context;
    if (Runs.Contains(Key))
    {
        return; // 相同 Context 的重复调用不重复安装。
    }

    const TSharedPtr<FRunData> Run = MakeShared<FRunData>();
    Runs.Add(Key, Run);
    if (!GameInstanceStartedHandle.IsValid())
    {
        GameInstanceStartedHandle = FWorldDelegates::OnStartGameInstance.AddUObject(
            this, &ThisClass::HandleGameInstanceStarted);
    }
    if (GEngine)
    {
        for (const FWorldContext& WorldContext : GEngine->GetWorldContexts())
        {
            UWorld* World = WorldContext.World();
            if (World && World->IsGameWorld() && Context.ShouldApplyToWorldContext(WorldContext))
            {
                AttachToGameInstance(World->GetGameInstance(), Key, Run);
            }
        }
    }
}

void UGameFeatureAction_ObserveCharacters::HandleGameInstanceStarted(UGameInstance* GameInstance)
{
    for (const auto& Pair : Runs)
    {
        AttachToGameInstance(GameInstance, Pair.Key, Pair.Value);
    }
}

void UGameFeatureAction_ObserveCharacters::AttachToGameInstance(
    UGameInstance* GameInstance,
    const FGameFeatureStateChangeContext& Context,
    const TSharedPtr<FRunData>& Run)
{
    if (!GameInstance || !GEngine || !Run || Run->bStopping)
    {
        return;
    }
    UWorld* World = GameInstance->GetWorld();
    if (!World || !World->IsGameWorld())
    {
        return;
    }
    const FWorldContext* WorldContext = GEngine->GetWorldContextFromWorld(World);
    const TWeakObjectPtr<UGameInstance> GIKey(GameInstance);
    if (!WorldContext || !Context.ShouldApplyToWorldContext(*WorldContext) ||
        Run->Requests.Contains(GIKey))
    {
        return;
    }
    UGameFrameworkComponentManager* Manager =
        GameInstance->GetSubsystem<UGameFrameworkComponentManager>();
    if (!Manager)
    {
        return;
    }

    const TWeakPtr<FRunData> WeakRun = Run;
    auto Delegate = UGameFrameworkComponentManager::FExtensionHandlerDelegate::CreateWeakLambda(
        this, [WeakRun](AActor* Actor, FName EventName)
        {
            const TSharedPtr<FRunData> State = WeakRun.Pin();
            if (!State || !Actor)
            {
                return;
            }
            const TWeakObjectPtr<AActor> ActorKey(Actor);
            const bool bRemoving =
                EventName == UGameFrameworkComponentManager::NAME_ExtensionRemoved ||
                EventName == UGameFrameworkComponentManager::NAME_ReceiverRemoved;
            if (bRemoving)
            {
                if (State->ObservedActors.Remove(ActorKey) > 0)
                {
                    UE_LOG(LogTemp, Log, TEXT("Observe END: %s"), *GetPathNameSafe(Actor));
                }
                return;
            }
            const bool bAdding =
                EventName == UGameFrameworkComponentManager::NAME_ExtensionAdded ||
                EventName == UGameFrameworkComponentManager::NAME_ReceiverAdded;
            if (bAdding && !State->bStopping && !State->ObservedActors.Contains(ActorKey))
            {
                State->ObservedActors.Add(ActorKey);
                UE_LOG(LogTemp, Log, TEXT("Observe BEGIN: %s"), *GetPathNameSafe(Actor));
            }
        });

    TSharedPtr<FComponentRequestHandle> Handle =
        Manager->AddExtensionHandler(ACharacter::StaticClass(), Delegate);
    if (Handle.IsValid())
    {
        Run->Requests.Add(GIKey, MoveTemp(Handle));
    }
}

void UGameFeatureAction_ObserveCharacters::StopRun(const TSharedPtr<FRunData>& Run)
{
    if (!Run || Run->bStopping)
    {
        return;
    }
    Run->bStopping = true;   // 先阻止新的接入。
    Run->Requests.Empty();  // 释放 Handler，可同步触发 ExtensionRemoved。
    // 防御性清理：Manager 已结束等情况下，不依赖一定收到移除通知。
    for (const TWeakObjectPtr<AActor>& Actor : Run->ObservedActors)
    {
        if (Actor.IsValid())
        {
            UE_LOG(LogTemp, Log, TEXT("Observe END (cleanup): %s"), *GetPathNameSafe(Actor.Get()));
        }
    }
    Run->ObservedActors.Empty();
}

void UGameFeatureAction_ObserveCharacters::OnGameFeatureDeactivating(
    FGameFeatureDeactivatingContext& Context)
{
    const FGameFeatureStateChangeContext Key = Context;
    if (const TSharedPtr<FRunData>* Found = Runs.Find(Key))
    {
        const TSharedPtr<FRunData> Run = *Found;
        StopRun(Run);
        Runs.Remove(Key);
    }
    if (Runs.IsEmpty())
    {
        FWorldDelegates::OnStartGameInstance.Remove(GameInstanceStartedHandle);
        GameInstanceStartedHandle.Reset();
    }
    Super::OnGameFeatureDeactivating(Context);
}

void UGameFeatureAction_ObserveCharacters::OnGameFeatureUnregistering()
{
    for (const auto& Pair : Runs)
    {
        StopRun(Pair.Value);
    }
    Runs.Empty();
    FWorldDelegates::OnStartGameInstance.Remove(GameInstanceStartedHandle);
    GameInstanceStartedHandle.Reset();
    Super::OnGameFeatureUnregistering();
}
```

将此 Action 添加到[[#实验 A：先用蓝图验证注入，不急着做冲刺]]的 GFD，使用已正确接入 Receiver 的测试 Character。分别测试：先 Active 后 PIE、先 Actor 后 Active、销毁 Actor、停用再激活、两个 PIE 实例。每个 Actor 在每个适用 Context 中应有一条建立和对应清理记录。

该实现的请求属于 **GameInstance（GI，游戏实例）**，所以每个 GI 只安装一个 Handler；Travel 后仍由新 Actor 的 Receiver 事件接入。它不创建 World 专属对象，因此不需要给每个 World 额外安装一份相同请求。若改成 World 特效、关卡对象或 LocalPlayer UI，必须增加对应对象的创建/销毁通知，不能直接把这个作用域照抄过去。结束的 GI 弱键可以在长时间运行工具中定期从记录中整理，不能误用它保活旧 GI。

### 蓝图可完成的工作

- 创建 Content-Only Game Feature Plugin。
- 创建并编辑 `GameFeatureData`。
- 配置 `Add Components`、`Add Cheats`、Data Registry 和 World Partition Actions。
- 用 Blueprint Actor Component 作为注入组件。
- 通过 Game Instance Subsystem 获取 `GameFrameworkComponentManager`。
- 调用 `Add Receiver`、`Remove Receiver`、`Send Extension Event`。
- 监听 Actor/Class Init State，并选择“已达到则立即调用”。
- 查询实现了 Init State Interface 的对象是否达到指定阶段。

### 蓝图接入 Receiver

如果 Actor 基类完全是 Blueprint：

1. BeginPlay 获取 `Game Framework Component Manager`。
2. 调用 `Add Receiver(Self)`。
3. EndPlay 调用 `Remove Receiver(Self)`。

但大型项目更推荐把这两步放到 C++ 项目基类的 `PreInitializeComponents`/`EndPlay`，原因是：注册更早、所有蓝图子类自动继承、不会因设计师漏接 EndPlay 而泄漏。

### Blueprint Init State 的局限

接口提供了 Blueprint 查询和委托 API，但完整的 `CanChangeInitState` / `HandleChangeInitState` 协调器更适合用 C++：

- 生命周期更早、更确定；
- `OnRep` 和 Possession 回调更完整；
- 可避免 Blueprint Tick 轮询；
- 更容易保证去初始化对称性。

推荐分工：C++ 负责状态推进，Blueprint 在 `GameplayReady` 后表现 UI/VFX/音频。

---

## 附录：版本核对、API 与参考资料

本附录用于版本升级、源码定位和查证。API 表只提供入口，不替代对应版本的签名、前置条件和失败处理。

### Beta 状态

原文记录的插件索引曾把 Modular Gameplay 和 Game Features 标为 Beta；**不要将这一历史记录当作所有 UE5 小版本的当前结论**。发布前在目标版本的插件描述与官方索引中核对支持状态：

- [Modular Gameplay plugin index](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/PluginIndex/ModularGameplay)
- [Game Features plugin index](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/PluginIndex/GameFeatures)

“Beta”不代表不能使用，而是项目应：

- 锁定引擎版本；
- 避免直接依赖私有实现类型；
- 用项目 Adapter/Policy 封装容易变化的 API；
- 升级时对 Feature 状态、Cook、PIE 和网络矩阵做回归。

### UE 5.0 与 5.1+

- Lyra 5.0 早于 Init State System，存在后来系统旨在解决的初始化竞态。
- 学习 Init State 应参考 5.1 或更高版本 Lyra。
- 网上文章可能把 Lyra 的 `ModularGameplayActors` 当成引擎插件内容，迁移前必须核对来源。

### 新版 API 的核对清单，而非精确引入版本表

不同版本 API 中可见 Feature 状态 Handle、依赖引用、批处理、预下载和 External Data Layer 等能力；本文未逐项核验它们首次出现的版本。不要凭本节推断旧版本必然支持，也不要为兼容旧教程直接复制私有 StateMachine 代码。按本地公开头文件核对：

- `ChangeGameFeatureTargetState`
- `LoadAndActivateGameFeaturePlugin`
- `DeactivateGameFeaturePlugin`
- Feature State Handle/Reference Controller（若项目版本提供）
- Project Policies

### 升级流程

1. 比较本地以下目录的 Public Headers：

```text
Engine/Plugins/Runtime/ModularGameplay/Source/ModularGameplay/Public/
Engine/Plugins/Runtime/GameFeatures/Source/GameFeatures/Public/
```

2. 查看 Lyra 对应版本 Upgrade Notes 和实现差异。
3. 先编译所有 Feature Modules。
4. 再验证编辑器发现、GFD 数据校验和 Asset Scan。
5. 执行[[#沿实验现象排错与验证]]测试矩阵。
6. 最后测试真实 Cook、Pak/IoStore、DLC 安装与 Dedicated Server。

### 示例验证记录应该如何维护

| 项目 | 本文状态 | 项目采用时补充 |
|---|---|---|
| 概念解释、生命周期作用域 | 已做部分官方资料对照 | 指定 UE 小版本与文档链接 |
| [[#实验 A：先用蓝图验证注入，不急着做冲刺]]蓝图实验 | 提供步骤，未本地运行 | PIE 模式、预期日志与实际结果 |
| [[#实验 B：将日志组件替换为最小 C++ 冲刺组件]] C++ 组件 | 提供文件级示例，未编译 | 编译配置、平台、修改点 |
| [[#带跨 Feature 依赖的 Init State 组件结构模板]]跨 Feature 模板 | 明确保留项目依赖与版本适配点 | 接口签名、真实条件、依赖实现者 |
| [[#先实现一个可审查的 Action：按上下文观察 Character]] Action 实验 | 提供实现，未编译/运行 | 多 Context、重复启停、GI 创建测试 |
| 多人、Cook、DLC | 提供设计与验收流程，未执行 | 独立进程测试及真实打包产物 |

遇到 API 文档与头文件不一致，记录具体版本与符号，不把“网上能搜到”当作本地可编译的证据。特别检查函数的 const、重载、回调参数、枚举值和所属模块。

### API 速查

以下是定位入口，不替代函数签名。使用前先确认：属于哪个模块、在哪个作用域调用、返回值由谁保存、失败怎么处理、何时解除。加载/停用接口尤其不能只看名称猜测同步性和最终资源状态。

### Component Manager

| API | 用途 |
|---|---|
| `GetForActor` | 从 Actor 找对应 GameInstance 的 Manager |
| `AddReceiver` / `RemoveReceiver` | 注册/移除可扩展 Actor |
| `AddGameFrameworkComponentReceiver` | 自动找 Manager 的静态辅助函数 |
| `AddComponentRequest` | 请求为某类 Receiver 添加组件 |
| `AddExtensionHandler` | 监听某 Actor Class 的扩展事件 |
| `SendExtensionEvent` | 给 Receiver 发送瞬时事件 |
| `RegisterInitState` | 注册全局有序 Init State Tag |
| `RegisterFeatureImplementer` | 为 Actor 注册一个 Feature 实现者 |
| `ChangeFeatureInitState` | 报告 Feature 状态变化 |
| `HasFeatureReachedInitState` | 查询某 Feature 是否达到/超过状态 |
| `HaveAllFeaturesReachedInitState` | 查询其他 Feature 是否全部达到状态 |
| `RegisterAndCallForActorInitState` | 监听具体 Actor，支持已达到立即回调 |
| `RegisterAndCallForClassInitState` | 监听某类 Actor 的 Feature 状态 |
| `DumpGameFrameworkComponentManagers` | 输出调试状态 |

### Init State Interface

| API | 用途 |
|---|---|
| `GetFeatureName` | 返回 Actor 内唯一 FeatureName |
| `RegisterInitStateFeature` | 注册 Implementer，不自动设置状态 |
| `UnregisterInitStateFeature` | EndPlay 时注销并解除通知 |
| `CanChangeInitState` | 无副作用地验证目标状态条件 |
| `HandleChangeInitState` | 执行状态跃迁副作用 |
| `TryToChangeInitState` | 尝试一个目标状态 |
| `ContinueInitStateChain` | 沿默认链尽可能推进 |
| `CheckDefaultInitialization` | 项目覆盖的统一检查入口 |
| `BindOnActorInitStateChanged` | 监听同 Actor 其他 Feature |
| `HasReachedInitState` | 查询本 Feature 是否已达到状态 |
| `GetDebugState` | 获取当前状态与调试说明 |

### Game Features Subsystem

| API | 用途 |
|---|---|
| `RegisterGameFeaturePlugin` | 注册插件 |
| `LoadGameFeaturePlugin` | 加载但不激活 |
| `LoadAndActivateGameFeaturePlugin` | 加载并激活 |
| `DeactivateGameFeaturePlugin` | 停用，目标回到 Loaded |
| `UnloadGameFeaturePlugin` | 卸载加载内容 |
| `ReleaseGameFeaturePlugin` | 释放 Feature 数据，不删除磁盘安装 |
| `ChangeGameFeatureTargetState` | 统一请求 Installed/Registered/Loaded/Active |
| `GetPluginState` | 查询当前公开状态 |
| `ForEachActiveGameFeature` | 遍历 Active Feature Data |
| `GetGameFeatureDataForActivePluginByURL` | 获取 Active Feature Data |
| `PredownloadGameFeaturePlugins` | 预下载所需 Feature 数据 |
| `AddObserver` / `RemoveObserver` | 监听 Feature 状态变化 |

### 核心概览

1. [Game Features and Modular Gameplay](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-features-and-modular-gameplay-in-unreal-engine)
2. [Game Framework Component Manager](https://dev.epicgames.com/documentation/en-us/unreal-engine/game-framework-component-manager-in-unreal-engine)
3. [Gameplay Framework](https://dev.epicgames.com/documentation/en-us/unreal-engine/gameplay-framework-in-unreal-engine)
4. [Plugins](https://dev.epicgames.com/documentation/en-us/unreal-engine/plugins-in-unreal-engine)
5. [Unreal Engine Modules](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-engine-modules)

### Modular Gameplay API

1. [ModularGameplay API Module](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay)
2. [UGameFrameworkComponentManager](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponentManager)
3. [IGameFrameworkInitStateInterface](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/IGameFrameworkInitStateInterface)
4. [UGameFrameworkComponent](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponent)
5. [EGameFrameworkAddComponentFlags](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/ModularGameplay/EGameFrameworkAddComponentFlags)

### Game Features API

1. [GameFeatures API Module](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures)
2. [UGameFeaturesSubsystem](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesSubsystem)
3. [UGameFeatureData](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeatureData)
4. [UGameFeatureAction](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeatureAction)
5. [UGameFeatureAction_AddComponents](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeatureAction_AddComponents)
6. [FGameFeatureComponentEntry](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/FGameFeatureComponentEntry)
7. [UGameFeaturesProjectPolicies](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesProjectPolicies)

### Lyra 与相关系统

1. [Lyra Sample Game](https://dev.epicgames.com/documentation/en-us/unreal-engine/lyra-sample-game-in-unreal-engine)
2. [Abilities in Lyra](https://dev.epicgames.com/documentation/en-us/unreal-engine/abilities-in-lyra-in-unreal-engine)
3. [Lyra Input Settings](https://dev.epicgames.com/documentation/en-us/unreal-engine/lyra-input-settings-in-unreal-engine)
4. [Asset Management](https://dev.epicgames.com/documentation/en-us/unreal-engine/asset-management-in-unreal-engine)
5. [Data Assets](https://dev.epicgames.com/documentation/en-us/unreal-engine/data-assets-in-unreal-engine)
6. [Cooking Content and Creating Chunks](https://dev.epicgames.com/documentation/en-us/unreal-engine/cooking-content-and-creating-chunks-in-unreal-engine)

### 图解与实验补充参考

- 请求所有权与 Receiver 契约：[UGameFrameworkComponentManager](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/ModularGameplay/UGameFrameworkComponentManager?lang=en-US)。
- 初始化接口与重载核对：[IGameFrameworkInitStateInterface](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/ModularGameplay/IGameFrameworkInitStateInterface?lang=en-US)。
- 多 World 过滤：[FGameFeatureStateChangeContext](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Plugins/GameFeatures/FGameFeatureStateChangeContext)。
- 从插件名称取得 URL：[GetPluginURLByName](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/GameFeatures/UGameFeaturesSubsystem/GetPluginURLByName?application_version=5.8)。
- 动态组件与属性复制：[Actor Component Replication](https://dev.epicgames.com/documentation/en-us/unreal-engine/replicating-actor-components-in-unreal-engine)。

阅读原则：概念页理解职责，API 页定位符号，本地源码确认分支条件，实验验证实际行为。本文新加入的 DashFeature 流程、资源账本和测试矩阵是教学/项目设计示例，不代表 Epic 为所有项目规定了唯一架构。

---

## 结论

Modular Gameplay 的价值不只是“动态 Add Component”，而是把三个长期难题放进同一架构：

1. **交付边界**：Game Feature Plugin 把玩法代码、数据和资产组织成可管理功能。
2. **运行时接入**：Component Manager 用 Receiver + 引用计数请求处理 Actor 与 Feature 的先后顺序。
3. **初始化正确性**：Init State 用条件和通知取代 Delay，解决多人复制、Possession、异步资源和后激活组件之间的竞态。

最稳妥的落地路径是：先只接入 Receiver 与 `Add Components`，再为确实存在竞态的 Pawn/PlayerState 功能引入 Init State，最后才建立 Experience、动态 Feature Set、Chunk/DLC 和自定义 Action。这样每增加一层复杂度，都对应一个已被验证的实际问题。
